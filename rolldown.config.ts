import { defineConfig } from 'rolldown';

export default defineConfig({
  input: {
    editor: 'src/client/editor/main.ts',
    'project-index': 'src/client/projectIndex/main.ts',
    search: 'src/client/search/main.ts',
    'page-list': 'src/client/pageList/main.ts',
    'page-menu': 'src/client/pageMenu/main.ts',
    'line-ui': 'src/client/lineUi/main.ts',
    'related-pages': 'src/client/relatedPages/main.ts',
    'status-bar': 'src/client/statusBar/main.ts',
    'image-modal': 'src/client/imageModal/main.ts',
    settings: 'src/client/settings/main.ts',
  },
  output: { dir: 'public/build', format: 'esm', sourcemap: true, minify: true },
  platform: 'browser',
});
