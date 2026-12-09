const bindingKey = 'tabbyConfigBinding';
const readOptions = { readAs: 'utf8', maxBytes: 8 * 1024 * 1024 };

export function createConfigReader(context, parse) {
  let reading = false;
  return async function readConfig(replace = false) {
    if (reading) throw new Error('正在读取 Tabby 配置，请稍后重试。');
    reading = true;
    try {
      const token = await context.storage.get(bindingKey);
      if (token && !replace) {
        const file = await context.ui.reopenFileHandle(token, readOptions);
        if (file.found) {
          try { return parse(file.data); }
          finally { await context.ui.closeFileHandle(file.handleId); }
        }
      }
      const file = await context.ui.openFile({
        ...readOptions, title: '选择并记住 Tabby 配置文件',
        filters: [{ name: 'Tabby YAML', extensions: ['yaml', 'yml'] }],
      });
      if (file.cancelled) return null;
      try {
        const source = parse(file.data);
        const { bindingToken } = await context.ui.bindFileHandle(file.handleId);
        try { await context.storage.set(bindingKey, bindingToken); }
        catch (error) {
          await context.ui.revokeFileBinding(bindingToken);
          throw error;
        }
        if (token) await context.ui.revokeFileBinding(token);
        return source;
      } finally { await context.ui.closeFileHandle(file.handleId); }
    } finally { reading = false; }
  };
}
