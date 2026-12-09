import { registerHostDomView } from './host-dom.mjs';
import plugin from './plugin.mjs';
import { mountPreview } from './preview-page.mjs';

const css = `
  .tabby-preview { padding: 16px 24px; max-width: 72rem; }
  .tabby-preview h2 { margin: 0 0 16px; }
  .tabby-preview h3 { margin: 16px 0 4px; font-size: 1em; }
  .tabby-preview button { border: 1px solid currentColor; border-radius: 5px; color: inherit; background: transparent; padding: 5px 10px; margin-right: 8px; cursor: pointer; }
  .tabby-preview button:disabled { opacity: .5; }
  .tabby-preview ul { padding-left: 20px; margin: 4px 0; }
  .tabby-preview li { padding: 3px 0; overflow-wrap: anywhere; }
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
