/**
 * Scoped Design Tokens for CradleHub Staff PWA
 *
 * Implements the approved forest green, warm cream, paper white, and gold palette
 * with Playfair Display, DM Sans, and IBM Plex Mono typography.
 */

export const STAFF_PWA_TOKENS = {
  colors: {
    // Core surfaces
    pageBg: "#F7F3EB", // Warm cream surface
    surface: "#FFFDF8", // Paper white work cards
    surfaceWarm: "#EDF0E7", // Soft muted green surface
    surfaceRaised: "#FFFDF8",

    // Brand colors
    forest: "#163A2B", // Primary brand forest green
    forestDark: "#0E2B20", // Deep forest
    softGreen: "#DFE8DF", // Soft green highlight
    gold: "#C8A96B", // Restrained warm gold accent
    goldLight: "#EEE3CA", // Pale gold badge tint

    // Typography
    textMain: "#1B2821", // Forest-charcoal ink
    textSecondary: "#475569", // Readable secondary text
    textMuted: "#6C746D", // Muted sage-slate metadata
    textInverse: "#F7F3EB",

    // Status chips
    successText: "#2F5C43",
    successBg: "#E0EADF",
    warningText: "#785925",
    warningBg: "#EEE3CA",
    errorText: "#A44B3F",
    errorBg: "#F3DFD8",

    // Controls and borders
    border: "#DEDFD5",
    borderStrong: "#CBD2C7",
    borderControl: "#6C746D",
    focusOutline: "#163A2B",
  },
  touch: {
    minTarget: "48px",
    scanTarget: "56px",
    spacing: "8px",
  },
  typography: {
    pageTitle: "font-display text-[32px] font-medium leading-[1.08] tracking-[-0.035em]",
    sectionTitle: "text-sm font-bold tracking-[-0.01em]",
    body: "text-[15px] font-normal leading-relaxed",
    secondary: "text-[13px] font-normal text-[#6C746D]",
    caption: "text-[10px] font-bold uppercase tracking-[0.16em]",
    timer: "font-mono text-[36px] font-semibold tabular-nums tracking-[-0.04em]",
  },
} as const;
