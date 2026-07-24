import { useState, useRef, useCallback, useEffect } from "react";
import { Leaf, Camera, Search, RotateCcw, Sun, Moon, CheckCircle2, AlertTriangle, Sparkles, Menu, X, Clock, Trash2 } from "lucide-react";

/* =====================================================================
   LIVE ANALYSIS
   ---------------------------------------------------------------------
   Runs entirely IN THE BROWSER using TensorFlow.js — no API, no key,
   no server, no rate limit. The model (a MobileNet-based classifier
   trained on the 38-class PlantVillage dataset) is the same one used
   by the "Plant AI" web app, featured in TensorFlow's own tfjs gallery:
   https://github.com/tensorflow/tfjs/blob/master/GALLERY.md
   https://github.com/Rishit-dagli/Greenathon-Plant-AI

   It downloads once (cached by the browser after that) from public,
   static hosting, then every later prediction happens 100% locally —
   nothing about the photo ever leaves the device.

   Requires the tfjs package:
     npm install @tensorflow/tfjs

   The model itself only returns a disease label + confidence score —
   it doesn't write advice like an LLM would — so cleanLabel()/
   buildAdvisory() below turn that label into the same shape the UI
   expects: { name, confidence, severity: "high"|"low", advisory: [...] }
===================================================================== */
import * as tf from "@tensorflow/tfjs";

// Defaults to files hosted in YOUR OWN project's public/model/ folder —
// run `node fetch-model.mjs` once to populate it (see that script for
// details). This means production serves the model from your own domain,
// with no dependency on any third-party server. You can override with
// VITE_MODEL_URL / VITE_LABELS_URL if you'd rather point at a CDN you control.
const MODEL_URL = import.meta.env.VITE_MODEL_URL || "/model/model.json";
const LABELS_URL = import.meta.env.VITE_LABELS_URL || "/model/class_indices.json";

// Loaded once and reused for every scan — this is what makes repeat
// predictions instant and offline-capable after the first visit.
let modelPromise = null;
let labelsPromise = null;

function getModel() {
  if (!modelPromise) {
    modelPromise = tf.loadLayersModel(MODEL_URL).catch((err) => {
      modelPromise = null; // let the next attempt retry instead of caching a failure
      throw new Error("Couldn't load the on-device model — check your internet connection and try again.");
    });
  }
  return modelPromise;
}
function getLabels() {
  if (!labelsPromise) {
    labelsPromise = fetch(LABELS_URL)
      .then((r) => r.json())
      .catch((err) => {
        labelsPromise = null;
        throw new Error("Couldn't load the disease label list — check your internet connection and try again.");
      });
  }
  return labelsPromise;
}

function loadImageEl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't read that image file."));
    img.src = dataUrl;
  });
}

// Model labels look like "Tomato___Late_blight" or "Corn_(maize)___Common_rust_".
// Turn that into a friendly "Tomato — Late Blight" style name.
function cleanLabel(raw) {
  let s = raw
    .replace(/___/g, " — ")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/\(\s*/g, "(").replace(/\s*\)/g, ")");
  s = s.replace(/\b\w/g, (c) => c.toUpperCase());
  return s;
}

// Keyword-matched, generic-but-practical advisory copy per disease family.
// Not a substitute for the nuance an LLM gives, but keeps every result
// actionable without needing a paid text-generation call.
function buildAdvisory(rawLabel) {
  const lower = rawLabel.toLowerCase();

  if (lower.includes("healthy")) {
    return {
      severity: "low",
      advisory: [
        "No signs of disease detected — keep up your current care routine.",
        "Water and fertilize on a regular schedule to keep the plant vigorous.",
        "Check leaves weekly so you catch any new spots or discoloration early.",
      ],
    };
  }

  const rules = [
    { k: ["rust"], tips: [
      "Remove and destroy heavily rusted leaves to slow the spread.",
      "Apply a sulfur- or copper-based fungicide labelled for rust.",
      "Avoid overhead watering; keep foliage dry when possible.",
      "Space plants out for better airflow to lower leaf humidity.",
    ]},
    { k: ["blight"], tips: [
      "Remove and destroy infected leaves and stems away from the field.",
      "Apply a copper-based or locally recommended fungicide promptly.",
      "Water at the base instead of overhead to keep foliage dry.",
      "Rotate crops next season to cut down soil-borne carryover.",
    ]},
    { k: ["spot"], tips: [
      "Pick off and dispose of spotted leaves to reduce spread.",
      "Apply a fungicide labelled for leaf spot diseases.",
      "Improve airflow between plants and avoid wetting the foliage.",
      "Mulch around the base to limit soil splashing onto leaves.",
    ]},
    { k: ["mildew"], tips: [
      "Improve air circulation by spacing and pruning crowded growth.",
      "Apply a sulfur-based or recommended fungicide at first sign.",
      "Water at the soil line, not on the leaves.",
      "Remove and discard the most severely affected leaves.",
    ]},
    { k: ["mold", "mould"], tips: [
      "Improve ventilation and reduce humidity around the plant.",
      "Remove affected leaves and any dropped debris nearby.",
      "Apply a fungicide labelled for mold control if it keeps spreading.",
    ]},
    { k: ["mosaic", "virus", "viral"], tips: [
      "Remove and destroy infected plants — viral infections can't be cured.",
      "Control aphids and other sap-sucking insects that spread it.",
      "Disinfect tools between plants to avoid spreading it further.",
      "Use certified virus-free seed or seedlings next planting.",
    ]},
    { k: ["wilt"], tips: [
      "Pull and destroy badly wilted plants to protect their neighbors.",
      "Improve soil drainage and avoid waterlogging around the roots.",
      "Rotate with an unrelated crop for a season or two.",
    ]},
    { k: ["rot"], tips: [
      "Remove and destroy rotting tissue right away.",
      "Improve drainage and cut back on watering.",
      "Apply a fungicide labelled for rot if it keeps spreading.",
    ]},
    { k: ["scab"], tips: [
      "Rake up and remove fallen leaves that harbor the fungus.",
      "Apply a fungicide labelled for scab at bud break next season.",
      "Prune to open up the canopy for better airflow.",
    ]},
    { k: ["hispa", "pest", "insect"], tips: [
      "Remove and destroy visibly damaged leaves.",
      "Protect or introduce natural predators where possible.",
      "Apply a recommended insecticide if the infestation is heavy.",
    ]},
  ];

  for (const rule of rules) {
    if (rule.k.some((kw) => lower.includes(kw))) {
      return { severity: "high", advisory: rule.tips };
    }
  }

  return {
    severity: "high",
    advisory: [
      "Isolate or mark the affected plant to track how it develops.",
      "Remove visibly damaged leaves to reduce spread.",
      "Confirm the exact treatment with your local agricultural extension office.",
    ],
  };
}

async function analyzeLeaf(previewDataUrl) {
  const [model, labels] = await Promise.all([getModel(), getLabels()]);
  const imgEl = await loadImageEl(previewDataUrl);

  const prediction = tf.tidy(() => {
    const tensor = tf.browser
      .fromPixels(imgEl)
      .resizeNearestNeighbor([224, 224])
      .toFloat()
      .div(tf.scalar(255))
      .expandDims();
    return model.predict(tensor);
  });

  const scores = await prediction.data();
  prediction.dispose();

  let bestIdx = 0;
  for (let i = 1; i < scores.length; i++) {
    if (scores[i] > scores[bestIdx]) bestIdx = i;
  }

  const rawLabel = labels[String(bestIdx)] ?? labels[bestIdx];
  if (!rawLabel) throw new Error("The model returned no readable result for this image.");

  const { severity, advisory } = buildAdvisory(rawLabel);

  return {
    name: cleanLabel(rawLabel),
    confidence: Math.round(scores[bestIdx] * 100),
    severity,
    advisory,
  };
}

/* ---- history persistence ----
   Stored entirely in this browser's localStorage — no backend needed.
   Each browser keeps its own history; nothing is sent anywhere except
   the Gemini call above.
===================================================================== */
const HISTORY_KEY = "leafreader_scan_history";

async function loadHistory() {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}
async function pushHistory(entry) {
  try {
    const existing = await loadHistory();
    const updated = [{ ...entry, time: Date.now() }, ...existing].slice(0, 20);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
    return updated;
  } catch {
    return [{ ...entry, time: Date.now() }];
  }
}
async function clearHistoryStore() {
  try {
    window.localStorage.removeItem(HISTORY_KEY);
  } catch {
    /* ignore — UI clears its own state regardless */
  }
}

const STEPS = [
  { icon: Camera, title: "Take a photo", text: "Snap or upload one clear photo of the leaf. No special camera or equipment needed." },
  { icon: Sparkles, title: "We take a look", text: "A trained model compares your photo against known diseases and picks the closest match, in seconds." },
  { icon: CheckCircle2, title: "Get a plan", text: "You'll see how serious it is and simple next steps — no waiting on someone to visit your field." },
];

const TIPS = [
  "Photograph one leaf at a time, filling most of the frame.",
  "Use natural daylight — avoid harsh shadows or flash.",
  "Pick a leaf that shows the spots or discoloration clearly.",
  "Hold the camera steady so the photo isn't blurry.",
];

export default function LeafReader() {
  const [theme, setTheme] = useState("light");
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [status, setStatus] = useState("Waiting for a photo");
  const [analyzing, setAnalyzing] = useState(false);
  const [result, setResult] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [bannerVisible, setBannerVisible] = useState(true);
  const [errorMsg, setErrorMsg] = useState(null);
  const [history, setHistory] = useState([]);
  const fileInputRef = useRef(null);

  useEffect(() => {
    loadHistory().then(setHistory);
  }, []);

  const scrollToId = (id) => {
    setMobileMenuOpen(false);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const isDark = theme === "dark";

  const loadFile = useCallback((f) => {
    if (!f || !f.type.startsWith("image/")) return;
    setFile(f);
    setResult(null);
    setErrorMsg(null);
    const reader = new FileReader();
    reader.onload = (e) => setPreview(e.target.result);
    reader.readAsDataURL(f);
    setStatus("Photo ready");
  }, []);

  const handleDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]);
  };

  const handleAnalyze = async () => {
    if (!file || !preview) return;
    setAnalyzing(true);
    setStatus("Looking closely…");
    setResult(null);
    setErrorMsg(null);
    try {
      const outcome = await analyzeLeaf(preview);
      setResult(outcome);
      setStatus("All done!");
      const updated = await pushHistory(outcome);
      setHistory(updated);
    } catch (err) {
      setErrorMsg(err && err.message ? err.message : "Something went wrong reading that photo.");
      setStatus("Couldn't get a read");
    } finally {
      setAnalyzing(false);
    }
  };

  const handleReset = () => {
    setFile(null);
    setPreview(null);
    setResult(null);
    setErrorMsg(null);
    setAnalyzing(false);
    setStatus("Waiting for a photo");
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleClearHistory = async () => {
    await clearHistoryStore();
    setHistory([]);
  };

  const openHistoryEntry = (entry) => {
    setResult(entry);
    setErrorMsg(null);
    document.getElementById("try-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <div data-theme={theme} className="lr-root">
      <style>{`
        .lr-root{
          --sky:#eef6f1;
          --card:#ffffff;
          --green:#2f9e5b;
          --green-dark:#207a45;
          --sun:#ffb84d;
          --ink:#22332a;
          --ink-soft:#6b7d70;
          --line:#e2ece5;
          --danger-bg:#fdeee7;
          --danger-text:#c2511f;
          --ok-bg:#e7f6ec;
          --ok-text:#207a45;
          --shadow: rgba(47,158,91,0.12);
          --shadow-soft: rgba(47,158,91,0.08);

          background:var(--sky);
          color:var(--ink);
          font-family:'Nunito','Segoe UI',ui-sans-serif,system-ui,sans-serif;
          line-height:1.6;
          min-height:100vh;
          transition:background .25s ease, color .25s ease;
        }
        .lr-root[data-theme='dark']{
          --sky:#141b16;
          --card:#1c261f;
          --green:#3fbd72;
          --green-dark:#59d489;
          --sun:#ffc266;
          --ink:#eaf3ec;
          --ink-soft:#93a89b;
          --line:#2a352d;
          --danger-bg:#3a2119;
          --danger-text:#ff9466;
          --ok-bg:#1c3324;
          --ok-text:#59d489;
          --shadow: rgba(0,0,0,0.35);
          --shadow-soft: rgba(0,0,0,0.25);
        }
        .lr-root *{ box-sizing:border-box; }
        html{ scroll-behavior:smooth; }
        .lr-root h1, .lr-root h2, .lr-root h3, .lr-root .lr-brand{ font-family:'Quicksand','Segoe UI',sans-serif; }
        .lr-wrap{ max-width:1000px; margin:0 auto; padding:0 20px 48px; overflow-x:hidden; }

        .lr-header{ display:flex; align-items:center; justify-content:space-between; padding:22px 0; gap:12px; position:relative; }
        .lr-brand{ display:flex; align-items:center; gap:10px; font-size:20px; font-weight:700; }
        .lr-header-right{ display:flex; align-items:center; gap:10px; }

        .lr-nav{ display:flex; align-items:center; gap:6px; }
        .lr-nav-link{
          background:none; border:none; cursor:pointer; font-family:inherit;
          font-size:14.5px; font-weight:700; color:var(--ink-soft);
          padding:8px 12px; border-radius:10px; transition:background .15s, color .15s;
        }
        .lr-nav-link:hover{ color:var(--green-dark); background:var(--ok-bg); }

        .lr-theme-btn, .lr-menu-btn{
          display:flex; align-items:center; justify-content:center;
          width:40px; height:40px; border-radius:50%; border:2px solid var(--line);
          background:var(--card); color:var(--ink); cursor:pointer;
          transition:border-color .15s, transform .1s;
          flex-shrink:0;
        }
        .lr-theme-btn:hover, .lr-menu-btn:hover{ border-color:var(--green); }
        .lr-theme-btn:active, .lr-menu-btn:active{ transform:scale(0.92); }
        .lr-menu-btn{ display:none; }

        .lr-mobile-menu{
          display:none; flex-direction:column; gap:4px;
          background:var(--card); border:1px solid var(--line); border-radius:14px;
          padding:10px; margin-bottom:14px; box-shadow:0 10px 24px var(--shadow-soft);
        }
        .lr-mobile-menu.open{ display:flex; }
        .lr-mobile-menu .lr-nav-link{ text-align:left; width:100%; }

        .lr-hero{ padding:20px 0 56px; }
        .lr-hero-grid{ display:grid; grid-template-columns:1fr 1fr; gap:40px; align-items:center; }
        .lr-h1{ font-weight:700; font-size:clamp(28px,4.5vw,44px); line-height:1.18; margin:0; }
        .lr-h1 .accent{ color:var(--green); }
        .lr-lede{ margin-top:14px; font-size:16.5px; color:var(--ink-soft); max-width:440px; }
        .lr-stat-row{ display:flex; gap:26px; margin-top:28px; flex-wrap:wrap; }
        .lr-stat .n{ font-size:21px; font-weight:700; color:var(--green-dark); display:block; }
        .lr-stat .l{ font-size:12.5px; color:var(--ink-soft); }

        .lr-card{ background:var(--card); border-radius:20px; padding:22px; box-shadow:0 12px 32px var(--shadow); }
        .lr-card-label{ font-size:14px; font-weight:700; color:var(--ink-soft); display:flex; justify-content:space-between; margin-bottom:12px; }
        .lr-status{ color:var(--green-dark); }

        .lr-dropzone{
          position:relative; aspect-ratio:4/3; border-radius:16px;
          background:var(--sky); display:flex; align-items:center; justify-content:center;
          overflow:hidden; cursor:pointer; border:2px dashed var(--line);
          transition:border-color .2s;
        }
        .lr-dropzone.drag{ border-color:var(--green); }
        .lr-dropzone img{ position:absolute; inset:0; width:100%; height:100%; object-fit:cover; }
        .lr-drop-hint{ text-align:center; color:var(--ink-soft); font-size:14px; padding:0 20px; }
        .lr-drop-hint strong{ color:var(--ink); display:block; font-size:16px; margin-bottom:4px; font-weight:700; }
        .lr-pulse{ position:absolute; inset:0; border-radius:16px; background:radial-gradient(circle, var(--shadow), transparent 70%); opacity:0; pointer-events:none; }
        .lr-pulse.active{ animation:lrpulse 1.3s ease-in-out infinite; opacity:1; }
        @keyframes lrpulse{ 0%,100%{ opacity:0.3; } 50%{ opacity:0.85; } }

        .lr-actions{ display:flex; gap:10px; margin-top:16px; }
        .lr-btn{ font-family:inherit; font-size:14.5px; font-weight:700; padding:12px 18px; border-radius:12px; border:none; cursor:pointer; display:inline-flex; align-items:center; gap:6px; transition:background .15s, transform .1s; }
        .lr-btn:active{ transform:scale(0.98); }
        .lr-btn-primary{ background:var(--green); color:#fff; flex:1; justify-content:center; }
        .lr-btn-primary:hover:not(:disabled){ background:var(--green-dark); }
        .lr-btn-ghost{ background:transparent; color:var(--ink-soft); border:2px solid var(--line); }
        .lr-btn-ghost:hover{ border-color:var(--ink-soft); color:var(--ink); }
        .lr-btn:disabled{ opacity:0.5; cursor:not-allowed; }

        .lr-result{ margin-top:16px; border-top:2px solid var(--line); padding-top:16px; }
        .lr-result-head{ display:flex; align-items:baseline; justify-content:space-between; gap:10px; }
        .lr-result-name{ font-family:'Quicksand',sans-serif; font-size:19px; font-weight:700; }
        .lr-result-conf{ font-size:13px; color:var(--ink-soft); white-space:nowrap; }
        .lr-severity{ display:inline-block; font-size:12px; font-weight:700; padding:4px 10px; border-radius:20px; margin-top:10px; }
        .lr-sev-high{ background:var(--danger-bg); color:var(--danger-text); }
        .lr-sev-low{ background:var(--ok-bg); color:var(--ok-text); }
        .lr-advisory{ margin-top:12px; font-size:14.5px; }
        .lr-advisory ul{ margin:8px 0 0; padding-left:18px; }
        .lr-advisory li{ margin-bottom:6px; }
        .lr-placeholder-note{ margin-top:14px; font-size:12.5px; color:var(--ink-soft); background:var(--sky); padding:10px 12px; border-radius:10px; }

        .lr-section{ padding:48px 0; border-top:1px solid var(--line); }
        .lr-section-title{ font-size:24px; font-weight:700; margin:0 0 8px; }
        .lr-section-lede{ color:var(--ink-soft); max-width:460px; margin-bottom:30px; font-size:15px; }
        .lr-steps{ display:grid; grid-template-columns:repeat(3,1fr); gap:18px; }
        .lr-step{ background:var(--card); border-radius:16px; padding:20px; box-shadow:0 6px 18px var(--shadow-soft); }
        .lr-step-icon{ width:36px; height:36px; border-radius:10px; background:var(--ok-bg); color:var(--green-dark); display:flex; align-items:center; justify-content:center; }
        .lr-step h3{ font-weight:700; font-size:16.5px; margin:12px 0 6px; }
        .lr-step p{ color:var(--ink-soft); font-size:14px; margin:0; }

        .lr-tips{ background:var(--card); border-radius:16px; padding:22px; box-shadow:0 6px 18px var(--shadow-soft); }
        .lr-tips ul{ padding-left:18px; color:var(--ink-soft); font-size:14.5px; margin:0; }
        .lr-tips li{ margin-bottom:8px; }

        .lr-about{ color:var(--ink-soft); font-size:14.5px; max-width:640px; }

        .lr-error-note{ background:var(--danger-bg); color:var(--danger-text); }

        .lr-history-head{ display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:22px; }
        .lr-history-clear{ padding:8px 14px; font-size:13px; white-space:nowrap; }
        .lr-history-empty{ display:flex; align-items:center; color:var(--ink-soft); font-size:14px; }
        .lr-history-list{ display:flex; flex-direction:column; gap:8px; }
        .lr-history-item{
          display:flex; align-items:center; gap:12px; width:100%;
          background:var(--card); border:1px solid var(--line); border-radius:14px;
          padding:12px 16px; font-family:inherit; cursor:pointer; text-align:left;
          box-shadow:0 4px 14px var(--shadow-soft); transition:border-color .15s, transform .1s;
        }
        .lr-history-item:hover{ border-color:var(--green); transform:translateY(-1px); }
        .lr-history-dot{ width:10px; height:10px; border-radius:50%; flex-shrink:0; }
        .lr-history-dot.lr-sev-high{ background:var(--danger-text); }
        .lr-history-dot.lr-sev-low{ background:var(--ok-text); }
        .lr-history-name{ flex:1; font-weight:700; font-size:14.5px; }
        .lr-history-conf{ font-size:12.5px; color:var(--ink-soft); }
        .lr-history-time{ font-size:12px; color:var(--ink-soft); white-space:nowrap; }
        @media (max-width:520px){
          .lr-history-name{ font-size:13.5px; }
          .lr-history-time{ display:none; }
        }

        .lr-banner{
          display:flex; align-items:flex-start; gap:10px;
          background:var(--ok-bg); color:var(--ok-text);
          font-size:13.5px; font-weight:600; line-height:1.5;
          padding:12px 20px; border-bottom:1px solid var(--line);
        }
        .lr-banner-text{ flex:1; }
        .lr-banner-close{
          background:none; border:none; cursor:pointer; color:inherit;
          flex-shrink:0; display:flex; align-items:center; justify-content:center;
          width:24px; height:24px; border-radius:6px; opacity:0.7;
        }
        .lr-banner-close:hover{ opacity:1; background:rgba(0,0,0,0.06); }

        .lr-about-grid{ display:flex; flex-direction:column; gap:32px; }

        @media (min-width:861px){
          .lr-wrap{ margin-left:calc(50% - 540px); margin-right:auto; }
        }
        @media (max-width:860px){
          .lr-hero-grid{ grid-template-columns:1fr; }
          .lr-steps{ grid-template-columns:1fr; }
        }
        @media (max-width:680px){
          .lr-nav{ display:none; }
          .lr-menu-btn{ display:flex; }
        }
        @media (max-width:520px){
          .lr-actions{ flex-direction:column; }
          .lr-stat-row{ gap:18px; }
          .lr-wrap{ padding:0 14px 40px; }
          .lr-header{ padding:16px 0; }
        }
      `}</style>

      <div className="lr-wrap">
        {bannerVisible && (
          <div className="lr-banner">
            <span className="lr-banner-text">
              <strong>Prototype notice:</strong> this runs a live AI read on your photo. For serious or spreading cases, confirm with your local agricultural extension office before treating at scale.
            </span>
            <button className="lr-banner-close" onClick={() => setBannerVisible(false)} aria-label="Dismiss notice">
              <X size={14} />
            </button>
          </div>
        )}

        <header className="lr-header">
          <div className="lr-brand">
            <Leaf size={24} color="var(--green)" />
            Leaf Reader
          </div>

          <nav className="lr-nav">
            <button className="lr-nav-link" onClick={() => scrollToId("how")}>How it works</button>
            <button className="lr-nav-link" onClick={() => scrollToId("history")}>Scan history</button>
            <button className="lr-nav-link" onClick={() => scrollToId("about")}>About Leaf Reader</button>
            <button className="lr-nav-link" onClick={() => scrollToId("description")}>Description</button>
          </nav>

          <div className="lr-header-right">
            <button
              className="lr-theme-btn"
              onClick={() => setTheme(isDark ? "light" : "dark")}
              aria-label="Toggle dark mode"
            >
              {isDark ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <button
              className="lr-menu-btn"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle menu"
            >
              {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
            </button>
          </div>
        </header>

        <div className={`lr-mobile-menu${mobileMenuOpen ? " open" : ""}`}>
          <button className="lr-nav-link" onClick={() => scrollToId("how")}>How it works</button>
          <button className="lr-nav-link" onClick={() => scrollToId("history")}>Scan history</button>
          <button className="lr-nav-link" onClick={() => scrollToId("about")}>About Leaf Reader</button>
          <button className="lr-nav-link" onClick={() => scrollToId("description")}>Description</button>
        </div>

        <section className="lr-hero">
          <div className="lr-hero-grid">
            <div>
              <h1 className="lr-h1">
                Not sure what's
                <br />
                wrong with your <span className="accent">crop</span>?
              </h1>
              <p className="lr-lede">
                Snap a photo of a leaf and get a quick read on what's going on — and what to do next.
                No lab visit, no waiting a week for someone to tell you.
              </p>
              <div className="lr-stat-row">
                <div className="lr-stat">
                  <span className="n">1–2 days</span>
                  <span className="l">saved vs. a field visit</span>
                </div>
                <div className="lr-stat">
                  <span className="n">-60%</span>
                  <span className="l">less pesticide used</span>
                </div>
                <div className="lr-stat">
                  <span className="n">+15–25%</span>
                  <span className="l">more income for farmers</span>
                </div>
              </div>
            </div>

            <div className="lr-card" id="try-card">
              <div className="lr-card-label">
                <span>Try it out</span>
                <span className="lr-status">{status}</span>
              </div>

              <div
                className={`lr-dropzone${dragOver ? " drag" : ""}`}
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
              >
                <div className={`lr-pulse${analyzing ? " active" : ""}`} />
                {preview ? (
                  <img src={preview} alt="Uploaded leaf preview" />
                ) : (
                  <div className="lr-drop-hint">
                    <Camera size={34} style={{ marginBottom: 10 }} />
                    <strong>Drop a leaf photo here</strong>
                    or tap to choose one from your phone
                  </div>
                )}
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                style={{ display: "none" }}
                onChange={(e) => e.target.files[0] && loadFile(e.target.files[0])}
              />

              <div className="lr-actions">
                <button
                  className="lr-btn lr-btn-primary"
                  disabled={!file || analyzing}
                  onClick={handleAnalyze}
                >
                  <Search size={16} /> Check this leaf
                </button>
                <button className="lr-btn lr-btn-ghost" onClick={handleReset}>
                  <RotateCcw size={15} /> Reset
                </button>
              </div>

              {errorMsg && (
                <div className="lr-result">
                  <div className="lr-placeholder-note lr-error-note">
                    <AlertTriangle size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
                    {errorMsg} — try a clearer, well-lit photo of a single leaf.
                  </div>
                </div>
              )}

              {result && !errorMsg && (
                <div className="lr-result">
                  <div className="lr-result-head">
                    <div className="lr-result-name">{result.name}</div>
                    <div className="lr-result-conf">{result.confidence}% confidence</div>
                  </div>
                  <span className={`lr-severity ${result.severity === "high" ? "lr-sev-high" : "lr-sev-low"}`}>
                    {result.severity === "high" ? "Needs attention" : "Low concern"}
                  </span>
                  <div className="lr-advisory">
                    <ul>
                      {result.advisory.map((a, i) => (
                        <li key={i}>{a}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="lr-placeholder-note">
                    <CheckCircle2 size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
                    AI-assisted read from your photo — not a lab-confirmed diagnosis.
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="lr-section" id="how">
          <h2 className="lr-section-title">How it works</h2>
          <p className="lr-section-lede">
            Three simple steps — the same whether you're using a phone in the field or a shared computer at a co-op center.
          </p>
          <div className="lr-steps">
            {STEPS.map((s, i) => (
              <div className="lr-step" key={i}>
                <div className="lr-step-icon">
                  <s.icon size={18} />
                </div>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="lr-section" id="history">
          <div className="lr-history-head">
            <div>
              <h2 className="lr-section-title">Scan history</h2>
              <p className="lr-section-lede">Your last few checks on this device, saved automatically.</p>
            </div>
            {history.length > 0 && (
              <button className="lr-btn lr-btn-ghost lr-history-clear" onClick={handleClearHistory}>
                <Trash2 size={14} /> Clear
              </button>
            )}
          </div>

          {history.length === 0 ? (
            <div className="lr-tips lr-history-empty">
              <Clock size={16} style={{ marginRight: 6, verticalAlign: -3 }} />
              No scans yet — check a leaf above and it'll show up here.
            </div>
          ) : (
            <div className="lr-history-list">
              {history.map((h, i) => (
                <button className="lr-history-item" key={i} onClick={() => openHistoryEntry(h)}>
                  <span className={`lr-history-dot ${h.severity === "high" ? "lr-sev-high" : "lr-sev-low"}`} />
                  <span className="lr-history-name">{h.name}</span>
                  <span className="lr-history-conf">{h.confidence}%</span>
                  <span className="lr-history-time">
                    {new Date(h.time).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="lr-section">
          <h2 className="lr-section-title">Getting the best result</h2>
          <p className="lr-section-lede">A good photo makes a big difference. A few quick tips:</p>
          <div className="lr-tips">
            <ul>
              {TIPS.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          </div>
        </section>

        <section className="lr-section" id="about">
          <div className="lr-about-grid">
            <div>
              <h2 className="lr-section-title">About Leaf Reader</h2>
              <p className="lr-about">
                Leaf Reader is a simple tool for spotting crop disease early. Instead of waiting for a
                field visit or guessing from a distance, upload one photo and get a quick read on what
                might be affecting the plant, along with practical next steps. It's built to work on any
                phone or shared computer, so it's usable wherever farmers already are.
              </p>
            </div>
            <div id="description">
              <h2 className="lr-section-title">Description</h2>
              <p className="lr-about">
                "Check this leaf" runs your photo through an open-source crop-disease classifier
                entirely on your own device using TensorFlow.js — no server, no API key, and after
                the model's first download, no internet connection needed either. It returns a real
                read (likely crop and disease, plus a confidence score), which Leaf Reader turns into
                a severity rating and practical next steps. Each result is saved to your scan history
                automatically so you can track what's come up over time.
              </p>
              <p className="lr-about">
                It's still a prototype: there's no reliable, verified dataset of Indian crop and leaf
                images with descriptions in local languages yet — a real gap that would need filling
                (ideally with agricultural research institutions or local extension programs) before
                this could give consistently trustworthy results for Indian farmers at scale.
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
