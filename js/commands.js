// Turns plain-English edit requests ("a bit brighter, warmer and add a blue sky")
// into setting changes. Runs locally; no AI service involved.

export const PRESETS = [
  { id: 'natural', name: 'Natural', settings: {} },
  { id: 'airy', name: 'Bright & airy', settings: { exposure: 0.3, contrast: 0, highlights: -0.35, shadows: 0.45, warmth: -0.05, saturation: 0, vibrance: 0.1 } },
  { id: 'warm', name: 'Warm & inviting', settings: { exposure: 0.1, contrast: 0.15, warmth: 0.3, vibrance: 0.2, shadows: 0.3 } },
  { id: 'crisp', name: 'Crisp & punchy', settings: { contrast: 0.3, highlights: -0.3, shadows: 0.2, vibrance: 0.3, sharpen: 0.6 } },
  { id: 'twilight', name: 'Twilight', settings: { twilight: true, contrast: 0.15, vibrance: 0.2 } },
];

const LOOK_KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'warmth', 'tint', 'saturation', 'vibrance', 'sharpen', 'greenGrass'];

const RANGES = {
  exposure: [-2, 2], contrast: [-0.5, 1], highlights: [-1, 1], shadows: [-1, 1], warmth: [-1, 1], tint: [-1, 1],
  saturation: [-1, 1], vibrance: [-1, 1], sharpen: [0, 1], greenGrass: [0, 1], windowPull: [0, 1], detail: [0.3, 2],
};

const LABELS = {
  exposure: 'Exposure', contrast: 'Contrast', highlights: 'Highlights', shadows: 'Shadows', warmth: 'Warmth', tint: 'Tint',
  saturation: 'Saturation', vibrance: 'Vibrance', sharpen: 'Sharpen', greenGrass: 'Green grass', windowPull: 'Window pull', detail: 'Detail',
};

// Each rule: pattern, then either a numeric delta for a key or a fixed set of values.
const RULES = [
  [/\b(reset|start over|undo all|original edit)\b/, { reset: true }],
  [/\bno twilight|day ?time|daylight\b/, { set: { twilight: false } }],
  [/\b(twilight|dusk shot|evening|night ?time|at night)\b/, { set: { twilight: true } }],
  [/\b(no|remove|original|keep the) (sky|sky replacement)\b|\bkeep (the )?sky\b/, { set: { sky: false } }],
  [/\b(golden|sunset|sunrise)\b/, { set: { sky: true, skyStyle: 'golden', twilight: false } }],
  [/\bdusk sky\b/, { set: { sky: true, skyStyle: 'dusk' } }],
  [/\bclear (blue )?sky|cloudless\b/, { set: { sky: true, skyStyle: 'clear' } }],
  [/\b(blue sky|replace (the )?sky|add (a )?sky|cloud(s|y)|fix (the )?sky|sky)\b/, { set: { sky: true, skyStyle: 'clouds' } }],
  [/\b(don'?t|do not|no) straighten|keep (the )?perspective|no vertical/, { set: { straighten: false } }],
  [/\b(straighten|vertical|level|perspective|keystone|tilt)/, { set: { straighten: true } }],
  [/\b(green(er)? (grass|lawn)|greener|green the (grass|lawn)|lawn|grass)\b/, { key: 'greenGrass', delta: 0.5 }],
  [/\b(window(s)?|view)\b.*\b(clear|visible|darker|pull|detail|recover|less blown)\b|\b(pull|recover|fix|show) (the )?(window|view)/, { key: 'windowPull', delta: 0.2 }],
  [/\b(lift|open( up)?|brighten|brighter|recover|more detail in) (the )?shadows\b|\bshadows? (brighter|lighter|up)\b/, { key: 'shadows', delta: 0.2 }],
  [/\b(deeper|darker|crush|deepen) (the )?shadows\b|\bshadows? (darker|down)\b/, { key: 'shadows', delta: -0.2 }],
  [/\b(tone down|recover|reduce|lower|bring down) (the )?highlights\b|\bhighlights? (down|darker)\b|\bless blown\b/, { key: 'highlights', delta: -0.2 }],
  [/\b(brighter|lighter|brighten|more light|too dark|underexposed|more exposure|lighten)\b/, { key: 'exposure', delta: 0.3 }],
  [/\b(darker|darken|too bright|overexposed|less exposure|moodier)\b/, { key: 'exposure', delta: -0.3 }],
  [/\b(more contrast|punchier|punchy|pop|more depth|dramatic)\b/, { key: 'contrast', delta: 0.15 }],
  [/\b(less contrast|flatter|flat|softer look|too harsh)\b/, { key: 'contrast', delta: -0.15 }],
  [/\b(warmer|warm(er)? (it )?up|too (cold|blue|cool)|cozier|cosier)\b/, { key: 'warmth', delta: 0.2 }],
  [/\b(cooler|colder|cool(er)? (it )?down|too (warm|yellow|orange))\b/, { key: 'warmth', delta: -0.2 }],
  [/\btoo (green)\b|\bmore magenta\b/, { key: 'tint', delta: 0.15 }],
  [/\btoo (magenta|pink|purple)\b|\bmore green tint\b/, { key: 'tint', delta: -0.15 }],
  [/\b(more (saturat|colou?r|vibran)|vibrant|colou?rful|richer)/, { key: 'vibrance', delta: 0.2 }],
  [/\b(less (saturat|colou?r)|desaturat|muted|too saturated|natural colou?rs?)/, { key: 'saturation', delta: -0.15 }],
  [/\b(sharper|sharpen|crisper|more detail)\b/, { key: 'sharpen', delta: 0.2 }],
  [/\b(less sharp|softer|too sharp)\b/, { key: 'sharpen', delta: -0.2 }],
];

function strength(text) {
  if (/\b(much|a lot|way|lots|really|very|significantly|heavily)\b/.test(text)) return 2;
  if (/\b(slightly|a bit|a little|a touch|bit|tad|subtly|little)\b/.test(text)) return 0.5;
  return 1;
}

/**
 * Applies a request to copies of settings/merge.
 * Returns { settings, merge, changes: [text], unknown: [text], preset }.
 */
export function interpret(text, settings, merge, defaults, presets) {
  const out = { settings: { ...settings }, merge: { ...merge }, changes: [], unknown: [] };
  const clauses = text.toLowerCase().split(/[,;.]|\band\b|\bthen\b|\bplus\b|\balso\b/).map((c) => c.trim()).filter(Boolean);
  for (const clause of clauses) {
    // Preset by name ("make it bright and airy" is split by "and", so check the whole text too).
    const preset = presets.find((p) => {
      const name = p.name.toLowerCase();
      if (p.id === 'twilight') return false;
      if (p.id === 'natural') return /^(the )?natural( look| preset| style)?$/.test(clause);
      return clause.includes(name) || clause.replace(/^(make it|go|use|apply) /, '') === name;
    });
    if (preset) {
      Object.assign(out.settings, presetValues(preset, defaults));
      out.changes.push(`Preset: ${preset.name}`);
      continue;
    }
    let matched = false;
    for (const [re, action] of RULES) {
      if (!re.test(clause)) continue;
      matched = true;
      if (action.reset) {
        Object.assign(out.settings, defaults);
        out.changes.push('Reset to defaults');
      } else if (action.set) {
        Object.assign(out.settings, action.set);
        out.changes.push(describeSet(action.set));
      } else {
        const target = action.key in out.merge ? out.merge : out.settings;
        const [lo, hi] = RANGES[action.key];
        const before = target[action.key];
        const v = Math.min(hi, Math.max(lo, before + action.delta * strength(clause)));
        target[action.key] = Math.round(v * 100) / 100;
        const d = target[action.key] - before;
        if (Math.abs(d) < 1e-6) out.changes.push(`${LABELS[action.key]} already at its limit`);
        else out.changes.push(`${LABELS[action.key]} ${d > 0 ? '+' : '−'}${Math.round(Math.abs(d) * 100)}`);
      }
      break;
    }
    if (!matched) out.unknown.push(clause);
  }
  // "bright and airy" gets split into two clauses; catch preset names in the full text.
  for (const p of presets) {
    if (p.id === 'natural' || p.id === 'twilight') continue;
    const name = p.name.toLowerCase().replace('&', 'and');
    if (text.toLowerCase().replace('&', 'and').includes(name) && !out.changes.includes(`Preset: ${p.name}`)) {
      Object.assign(out.settings, presetValues(p, defaults));
      out.changes = out.changes.filter((c) => !/^(Exposure|Contrast|Highlights|Shadows|Warmth|Saturation|Vibrance)/.test(c));
      out.unknown = out.unknown.filter((u) => !name.includes(u.replace(/^(make it|go|use|apply|more) /, '')));
      out.changes.push(`Preset: ${p.name}`);
    }
  }
  return out;
}

function describeSet(set) {
  if ('sky' in set) return set.sky ? `Sky: ${set.skyStyle}` : 'Sky replacement off';
  if ('twilight' in set) return set.twilight ? 'Virtual twilight on' : 'Virtual twilight off';
  if ('straighten' in set) return set.straighten ? 'Straighten verticals on' : 'Straighten verticals off';
  return 'Updated';
}

export function presetValues(preset, defaults) {
  const base = {};
  for (const k of LOOK_KEYS) base[k] = defaults[k];
  return { ...base, ...preset.settings };
}

export function lookOf(settings) {
  const o = {};
  for (const k of LOOK_KEYS) o[k] = settings[k];
  o.twilight = settings.twilight;
  return o;
}
