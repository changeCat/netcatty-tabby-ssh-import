import { registerHostDomView } from './host-dom.mjs';
import plugin from './plugin.mjs';
import { mountPreview } from './preview-page.mjs';
import { version } from './version.mjs';

const css = `
  .tabby-preview {
    --plugin-line: color-mix(in srgb, currentColor 16%, transparent);
    --plugin-tint: color-mix(in srgb, currentColor 4%, transparent);
    max-width: 64rem; margin: 0 auto; padding: clamp(16px, 3%, 36px);
    font: 14px/1.6 var(--font-sans, system-ui), sans-serif; overflow-wrap: anywhere;
  }
  .tabby-preview, .tabby-preview * { box-sizing: border-box; }
  .tabby-preview h2, .tabby-preview h3, .tabby-preview h4, .tabby-preview p { margin: 0; }
  .page-header, .panel-heading, .actions, .pager {
    display: flex; align-items: center; flex-wrap: wrap; gap: 10px;
  }
  .page-header, .panel-heading { justify-content: space-between; gap: 14px 24px; }
  .page-header h2 { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; font-size: 24px; line-height: 1.3; }
  .plugin-version { font-size: 13px; font-weight: 500; color: hsl(var(--muted-foreground)); white-space: nowrap; }
  .tabby-preview > p, .preview-panel > p, .apply-section > p, .tabby-preview article > p {
    color: hsl(var(--muted-foreground)); margin-top: 8px;
  }
  .tabby-preview button {
    font: inherit; font-weight: 500; color: inherit; background: transparent;
    padding: 7px 14px; border: 1px solid var(--plugin-line); border-radius: 7px; cursor: pointer;
  }
  .tabby-preview button:hover:not(:disabled) { background: hsl(var(--muted)); }
  .tabby-preview button.primary {
    color: hsl(var(--primary-foreground)); background: hsl(var(--primary)); border-color: transparent;
  }
  .tabby-preview button.primary:hover:not(:disabled) { background: hsl(var(--primary) / .9); }
  .tabby-preview button:disabled { opacity: .5; cursor: default; }
  .tabby-preview button:focus-visible, .tabby-preview summary:focus-visible {
    outline: 2px solid hsl(var(--ring)); outline-offset: 2px;
  }
  .preview-panel { border-top: 1px solid var(--plugin-line); margin-top: 24px; padding-top: 22px; }
  .preview-panel h2 { font-size: 18px; line-height: 1.4; }
  .result-sections { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .result-sections:not(:empty) { margin-top: 18px; }
  .result-sections > button { justify-self: start; }
  .result-group, .result-sections details, .tabby-preview article {
    padding: 14px 18px; border: 1px solid var(--plugin-line); border-radius: 10px; background: var(--plugin-tint);
  }
  .result-group h3 { display: flex; align-items: center; gap: 8px; font-size: 14px; }
  .result-group h3 > span {
    padding: 0 8px; border-radius: 12px; background: hsl(var(--muted)); color: hsl(var(--muted-foreground));
    font-size: 12px; font-variant-numeric: tabular-nums;
  }
  .item-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .selection-option { display: flex; align-items: baseline; gap: 8px; cursor: pointer; }
  .selection-option input { flex: none; margin: 0; accent-color: hsl(var(--primary)); }
  .result-group h3 .selection-option { margin-left: auto; font-size: 13px; font-weight: 500; }
  .result-group > div, .result-sections summary + div { margin-top: 12px; }
  .result-sections summary { font-weight: 600; cursor: pointer; }
  .apply-section { margin-top: 14px; }
  .apply-section > div, .pager, .tabby-preview article > button, .tabby-preview article > .actions { margin-top: 14px; }
  .tabby-preview h4 { font-size: 16px; }
  .tabby-preview code { font-size: 13px; }
  .key-review > p { margin: 8px 0 12px; }
  .key-review > input { max-width: 100%; width: 22rem; padding: 7px 10px; font: inherit; color: inherit; background: transparent; border: 1px solid var(--plugin-line); border-radius: 6px; }
  .key-review article > label, .key-review details { margin-top: 10px; }
  .key-review article h4 { margin-bottom: 8px; font-size: 14px; }
  .key-path { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 10px; }
  .key-path code { min-width: 0; user-select: text; }
  .key-path button { padding: 2px 8px; font-size: 12px; }
  .tabby-preview article p:empty { display: none; }
  .tabby-preview article p button { margin: 4px 8px; }
  .table-scroll { max-width: 100%; overflow-x: auto; margin: 12px 0; }
  .tabby-preview table { border-collapse: collapse; width: 100%; min-width: 24rem; }
  .tabby-preview td, .tabby-preview th {
    text-align: left; vertical-align: top; padding: 8px 12px; border-bottom: 1px solid var(--plugin-line);
  }
  .tabby-preview th { background: var(--plugin-tint); }
`;

export default {
  activate(context) {
    return plugin.activate(context, preview => {
      const view = registerHostDomView(context.views, 'io.github.netcatty-tabby-ssh-import.preview',
        root => mountPreview(root, preview, version), css);
      context.subscriptions.add(view);
    });
  },
};
