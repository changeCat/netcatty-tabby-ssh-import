import { registerHostDomView } from './host-dom.mjs';
import plugin from './plugin.mjs';
import { mountPreview } from './preview-page.mjs';

const css = `
  .tabby-preview { padding: 16px 24px; max-width: 72rem; }
  .tabby-preview h2 { margin: 0 0 16px; }
  .tabby-preview h3 { margin: 16px 0 4px; font-size: 1em; }
  .tabby-preview button { border: 1px solid currentColor; border-radius: 5px; color: inherit; background: transparent; padding: 5px 10px; margin-right: 8px; cursor: pointer; }
  .tabby-preview button:disabled { opacity: .5; }
  .tabby-preview article { border: 1px solid color-mix(in srgb, currentColor 25%, transparent); border-radius: 6px; margin: 8px 0; padding: 10px 14px; }
  .tabby-preview h4 { margin: 0; font-size: 1em; }
  .tabby-preview p { margin: 8px 0; overflow-wrap: anywhere; }
  .tabby-preview table { border-collapse: collapse; table-layout: fixed; width: 100%; margin: 8px 0; }
  .tabby-preview td, .tabby-preview th { text-align: left; vertical-align: top; padding: 6px 8px; overflow-wrap: anywhere; border-bottom: 1px solid color-mix(in srgb, currentColor 20%, transparent); }
  .tabby-preview th { background: color-mix(in srgb, currentColor 8%, transparent); }
  .tabby-preview details { margin: 12px 0 22px; }
  .tabby-preview summary { cursor: pointer; }
  .tabby-preview span { margin-right: 8px; }
`;

export default {
  activate(context) {
    return plugin.activate(context, preview => {
      const view = registerHostDomView(context.views, 'io.github.netcatty-tabby-ssh-import.preview',
        root => mountPreview(root, preview), css);
      context.subscriptions.add(view);
    });
  },
};
