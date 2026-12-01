---
schema: design-doc/v1
designSystem:
  id: oracle-redwood
  mode: reference
  implementation: oracle-jet

references:
  external:
    - public-redwood-guidance
    - oracle-jet-theming-docs
  internal:
    - redwood-theme skill (user-provided, used to author this file)

policy:
  must:
    - "Use Redwood defaults unless this file explicitly allows an override."
    - "Flag conflicts between requested UI and documented Redwood usage rules instead of silently restyling."
    - "Apply Redwood philosophy checks for task clarity, hierarchy, and UI restraint, not just color and font."
    - "Use Oracle Sans as the first font-family option when available."
    - "Choose and name a Redwood page archetype for every screen before building layout."
    - "Reserve Oracle Red for the oval O logo and the About screen only."
    - "Use no em dashes in any UI copy, microcopy, tooltip, or documentation for this repository."
  should:
    - "Prefer Redwood-native spacing, typography, elevation, and interaction patterns."
    - "Keep the user's main task spine and next step obvious on every screen."
    - "Use flat sections, hairline dividers, metric bands, rows, tables, and split panes before card grids."
    - "Prefer Oracle JET Redwood components and theme classes before custom CSS."
  avoid:
    - "Do not introduce card-grid dashboards, gradient glows, glassmorphism, pulsing motion, or marketing hero composition."
    - "Do not use border-radius above 12px on layout surfaces."
    - "Do not use serif display headings unless an editorial Redwood pattern supports it."
    - "Do not use Oracle Red, purple, or saturated SaaS gradients as general accent color."
  conflictResolution:
    - "feature docs > component docs > DESIGN.md > user-provided Redwood guidance > public Redwood guidance > Oracle JET docs > agent preference"

visualLanguage:
  typography:
    fontFamily: "\"Oracle Sans\", \"Oracle Sans UI\", \"Helvetica Neue\", \"Segoe UI\", Arial, sans-serif"
    guidance: "Oracle Sans first. Strong unornamented page titles. Compact operational labels. No serif display."
  shell:
    guidance: "Deep teal rail for product navigation, top page header per screen, thin Redwood strip cue at the top of the work area, footer with copyright and Privacy link. Chrome must support orientation or action, never decoration."
  surfaces:
    guidance: "Warm neutral canvas, near-white work surfaces, flat sections with hairline dividers, metric bands and split panes over floating cards."
    radius: "4px to 8px for controls, inputs, and surfaces. Never above 12px."
    elevation: "Subtle structural shadow only for overlays. Repeated surfaces do not float."
  color:
    canvas: "#f7f5f2"
    surface: "#fffdfa"
    rail: "#1f3d40"
    accent: "#2f6871"
    accentSoft: "#e4f2f5"
    warm: "clay #c94735, orange #d87908, green #5f8b4c, aqua #36a3a0"
    logoOnly: "Oracle Red #C74634"
    guidance: "Deep teal accent. Warm Redwood semantic tints. Oracle Red is logo-only."

adoption:
  mode: redwood-with-local-deltas
  allowedOverrides:
    - "Deep teal (#2f6871) as the single app accent, with pale teal (#e4f2f5) selection fills."
    - "A supported dark variant exposed as a user toggle (light remains the default)."
    - "A self-contained thin linear strip cue when the official Redwood strip asset is not bundled."
    - "Compact density on data tables and the model list for scanning."
  forbiddenOverrides:
    - "Replacing Redwood patterns wholesale without an ADR."
    - "Introducing a second visual language or ad hoc token set."
    - "Promoting Oracle Red to a general accent."

patterns:
  approved:
    - "Master-detail for model browsing (list pane plus detail pane)."
    - "Form/edit flow for Configure, Settings, and first-run Privacy."
    - "Operational dashboard for History and Conversion Progress."
    - "Executive brief for the post-conversion Success screen."
    - "Metric bands with internal dividers for all grouped metrics."
  disallowed:
    - "Card-grid model galleries or dashboards."
    - "Four floating metric widgets instead of one divided band."
    - "Decorative chart or hero panels that do not advance the task."

components:
  button:
    guidance: "Primary actions are dark neutral (ink) buttons. Secondary actions are neutral outline. Tool actions use compact icon buttons."
  form-field:
    guidance: "Compact rectangular inputs at 4px to 6px radius. Label plus optional hint plus rich tooltip with Oracle doc links where a concept needs explanation."
  table:
    guidance: "Row density, column alignment, quiet pale-teal selection states, expandable detail rows. No decorative row cards."
  status:
    guidance: "Compact low-radius chips in muted semantic tints. Four conversion states: Preconfigured, Compatible, Warning, Block. History adds Completed, Cancelled, Failed, Evicted."
  shell:
    guidance: "Deep teal rail, thin strip cue, footer. Used for product context, not decoration."

implementationHints:
  jet:
    theme: redwood
    cdn: "https://static.oracle.com/cdn/jet/17.1.0/default/css/redwood/oj-redwood-min.css"
    customization: limited-css-variable-overrides
    escalateToCustomThemeWhen:
      - "The repo needs broad reusable divergence from Redwood defaults."
      - "A new archetype or component pattern not covered here is required."

governance:
  updateWhen:
    - "A new visual override is introduced."
    - "A screen's archetype changes."
    - "Component styling diverges from Redwood."
    - "JET theme strategy changes."
    - "Interaction or copy patterns diverge from Redwood tenets."
---

# ONNX Forge Design Governance

## Intent

ONNX Forge is a single-user, containerized developer tool for converting Hugging Face embedding models into Oracle-augmented ONNX bundles. The product tone is practical, calm, and enterprise-grade: a developer or DBA should be able to find a model, understand its Oracle compatibility, configure a conversion, and walk away with a loadable bundle without fighting the interface.

This file governs how ONNX Forge adopts Oracle Redwood. Redwood is referenced, not recopied. Local deltas are explicit and bounded. The goal is that any agent or contributor producing UI for this repository produces something that is recognizably Redwood in both look and task philosophy.

## Redwood Mapping

ONNX Forge is Redwood-with-local-deltas. Every screen is built to a named Redwood archetype rather than a generic dashboard layout:

| Screen | Archetype | Task spine | Primary next action |
|---|---|---|---|
| Model Browser | Master-detail | Find and assess a model | Configure conversion (in detail pane) |
| Configure | Form/edit flow | Set conversion parameters | Start conversion (top right and summary rail) |
| Conversion Progress | Operational task view | Watch the conversion run | Auto-advances to Success |
| Success | Executive brief | Confirm the result and get the bundle | Download bundle (top right) |
| History | Operational dashboard | Review and retrieve past conversions | Download or re-convert (per row) |
| Settings | Form/edit flow | Configure connection, storage, privacy | Inline section edits |
| First-run Privacy | Form | Understand and set telemetry | Continue to ONNX Forge |

## Visual Language

- Typography: Oracle Sans first, with Helvetica Neue and system fallbacks. Strong, unornamented page titles. No serif display headings.
- Shell: a deep teal rail for product navigation, a top page header per screen, a thin Redwood strip cue at the top of the work area, and a footer carrying the short copyright and the Privacy link.
- Surfaces: warm neutral canvas behind near-white work surfaces. Flat sections separated by hairline dividers. Grouped metrics use a single divided metric band, never separate floating widgets.
- Shape: 4px to 8px radius on controls and surfaces. Never above 12px on layout surfaces.
- Color: deep teal (#2f6871) is the single app accent, with pale teal (#e4f2f5) selection fills. Warm Redwood tints (clay, orange, green, aqua) carry semantic meaning. Oracle Red (#C74634) is reserved for the oval O logo and the About screen.
- Elevation: subtle and structural. Repeated surfaces do not float. No glassmorphism, gradient orbs, or heavy shadows.
- Strip: a thin linear cue, not decorative wallpaper. The repo currently ships a self-contained thin linear strip; it may be swapped for the official Redwood strip asset when bundling is permitted.

## Approved Patterns

- Master-detail browsing: a list pane of model rows plus a detail pane showing the selected model's metadata band, pre-flight checks, and the convert action.
- Divided metric bands for History stats and the Success verification summary.
- Data tables with expandable detail rows for History.
- Compact form sections with hairline dividers and rich field tooltips that link to canonical Oracle documentation.
- A supported dark theme exposed as a user toggle, with light as the Redwood-calibrated default.

## Philosophy and Tenets

- Clarity of purpose before pixels. Each screen states its task in the page header and exposes the primary action at the top right.
- The main task spine is always visible: browse, assess, configure, convert, retrieve.
- Minimal text. Tooltips carry the depth so the surface stays uncluttered.
- No decorative hierarchy. Sections are flat and divided by hairlines, not nested in stacked cards.
- The Browser uses a real master-detail split rather than a card gallery, because the task is assessment and selection, not visual browsing.
- Metrics are presented as evidence in bands, not as ornamental tiles.

## Avoid

- Card-grid model galleries or dashboards.
- Gradient glows, radial color fields, pulsing or decorative motion.
- Serif display headings.
- Border radius above 12px on layout surfaces.
- Oracle Red, purple, or saturated SaaS gradients used as general accent.
- Four floating metric widgets where one divided band communicates better.
- Em dashes anywhere in UI copy or documentation.

## Component Notes

Pattern-level only; detailed component behavior belongs in component specs.

- Buttons: dark neutral primary, neutral outline secondary, compact icon buttons for tools.
- Form fields: compact rectangular inputs, label plus optional hint, rich tooltips with Oracle doc links where a concept needs explaining.
- Tables: row density, aligned columns, quiet pale-teal selection, expandable detail rows.
- Status chips: compact, low radius, muted semantic tints. Conversion states are Preconfigured, Compatible, Warning, Block. History adds Completed, Cancelled, Failed, Evicted.
- Rail: deep teal, product navigation plus recent jobs, theme toggle and version pinned to the foot.

## Implementation Notes

- Prefer Oracle JET Redwood components and theme classes for buttons, forms, tables, list views, collection-detail flows, tabs, and navigation before writing custom CSS.
- Reference the Oracle JET Redwood theme CSS at the CDN noted in the YAML block as the implementation baseline.
- Express the deep teal accent and the dark variant as bounded CSS variable overrides, not a forked theme.
- Escalate to an ADR or custom theme if the product needs broad reusable divergence from Redwood defaults, or a new archetype not covered above.
- Do not treat Oracle JET theme conformance alone as proof of Redwood alignment. The philosophy checks still apply.

## Governance

Update this file when a new visual override is introduced, a screen's archetype changes, component styling diverges from Redwood, the JET theme strategy changes, or interaction and copy patterns drift from Redwood tenets.

### Open questions and documented deltas

1. Default theme. Redwood's visual calibration is light. ONNX Forge ships light as the default and keeps a dark variant as a user toggle. An earlier product preference favored dark default; this file records light default as the Redwood-aligned choice, open to reversal by an explicit product decision.
2. Strip asset. The repo ships a self-contained thin linear strip cue. Swapping in the official Redwood strip asset is preferred once bundling and licensing are confirmed.
3. Oracle Sans. The font is proprietary and not bundled. The stack falls back to Helvetica Neue and system fonts until Oracle Sans is available in the container.
