/**
 * Centralized Crepe feature policy + feature configs.
 *
 * ARCHITECTURE.md §1 (R2 feature policy) + IMPLEMENTATION_PLAN.md R2.2.
 *
 * Crepe is the baseline WYSIWYG product layer. Rather than blindly accepting
 * all Crepe defaults, R2 uses an explicit allow/deny policy. The defaults enable
 * `latex`, `code-mirror` and `image-block`; we turn those off because:
 *
 * - `latex` is outside the approved baseline (PRD §5 non-goals; math needs
 *   separate approval).
 * - `code-mirror` is Crepe's fenced-code-block editor UI, NOT Alizarin Source
 *   Mode (R7). Keeping it off avoids a second editing authority.
 * - `image-block` carries upload UI whose local-asset/path behavior is not yet
 *   designed. Disabling it falls back to the standard Markdown `image` node, so
 *   image parse/render support still works (PRD §3.2).
 *
 * `top-bar` and `ai` are already off by default and stay off.
 *
 * This is the ONLY place features are configured. React components mount the
 * editor through {@link createEditor} and never build a parallel Crepe config.
 */

import { Crepe, type CrepeConfig, type CrepeFeature } from '@milkdown/crepe'

/**
 * The approved R2 feature set. `true` enables a Crepe feature, `false` pins it
 * off (overriding Crepe defaults). Keys are exhaustive over `CrepeFeature` so
 * the policy stays explicit and reviewable.
 */
export const R2_FEATURES: Record<CrepeFeature, boolean> = {
  [Crepe.Feature.Cursor]: true,
  [Crepe.Feature.ListItem]: true,
  [Crepe.Feature.LinkTooltip]: true,
  [Crepe.Feature.BlockEdit]: true,
  [Crepe.Feature.Placeholder]: true,
  [Crepe.Feature.Toolbar]: true,
  [Crepe.Feature.Table]: true,
  [Crepe.Feature.Latex]: false,
  [Crepe.Feature.TopBar]: false,
  [Crepe.Feature.AI]: false,
  [Crepe.Feature.CodeMirror]: false,
  [Crepe.Feature.ImageBlock]: false,
}

/**
 * Build the Crepe `features` map. Callers may pass overrides only through the
 * single `createEditor` construction path (used by tests to exercise the factory
 * without UI-heavy features); production always uses {@link R2_FEATURES}.
 */
export function buildCrepeFeatures(
  overrides: Partial<Record<CrepeFeature, boolean>> = {},
): Partial<Record<CrepeFeature, boolean>> {
  return { ...R2_FEATURES, ...overrides }
}

/**
 * Build Crepe `featureConfigs`. Values are drawn from Alizarin semantic tokens
 * (the theme authority) rather than stock Crepe styling, so the caret/placeholder
 * stay on the Alizarin accent. The remaining Crepe component visuals are themed
 * through the CSS variable bridge in `editor-theme.css`.
 */
export function buildCrepeFeatureConfigs(): CrepeConfig['featureConfigs'] {
  return {
    // Caret is an allowed accent use (DESIGN_HANDOFF §8). `var(--accent)` keeps
    // it on the active theme accent; `virtual` adds the secondary selection caret.
    [Crepe.Feature.Cursor]: {
      color: 'var(--accent)',
      width: 2,
      virtual: true,
    },
    // Empty-document hint only; `doc` mode shows one hint, not per-block noise.
    [Crepe.Feature.Placeholder]: {
      text: 'A quiet place to write.',
      mode: 'doc' as const,
    },
  }
}
