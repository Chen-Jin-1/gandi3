// player/webpack.config.cjs
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');

module.exports = {
  mode: 'production',
  // 入口
  entry: path.resolve(__dirname, 'main.js'),
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'gandi3-player.js',
    library: { type: 'module' },
    clean: true,
  },
  experiments: {
    outputModule: true, // 输出 ESM
  },
  resolve: {
    extensions: ['.js', '.json'],
    alias: {
      '@gandi3/vm': path.resolve(repoRoot, 'packages/vm/src'),
      '@gandi3/render': path.resolve(repoRoot, 'packages/render/src'),
    },
    fallback: {
      fs: false,
      path: require.resolve('path-browserify'),
      buffer: require.resolve('buffer/'),
      process: require.resolve('process/browser'),
    },
  },
  module: {
    rules: [
      // raw-loader：.vert/.frag/.txt 等当字符串
      {
        test: /\.(vert|frag|glsl|txt)$/,
        type: 'asset/source',
      },
      // 字体 → base64 字符串（对应 base64-loader）
      {
        test: /\.(ttf|otf|woff2?)$/,
        type: 'asset/inline',
        generator: { dataUrl: (content) => content.toString('base64') },
      },
      // worker-loader?inline=true → 内联 worker 脚本字符串
      {
        test: /extension-worker(\.js)?$/,
        type: 'asset/source',
      },
      // 音频 / 图片 → 输出文件，返回 URL
    {
      test: /\.(mp3|wav|ogg|png|jpg|jpeg|gif|svg|webp)$/,
      type: 'asset/resource',
    },
    // 字体 → base64 内联（scratch-render 期望 base64-loader 返回字符串）
    {
      test: /\.(ttf|otf|woff2?)$/,
      type: 'asset/inline',
      generator: {
        dataUrl: (content) => content.toString('base64'),
      },
    },
    // 着色器文本 → raw-loader 字符串
    {
      test: /\.(vert|frag|glsl)$/,
      type: 'asset/source',
    },
    ],
  },
  plugins: [],
  optimization: {
    minimize: false, // 先不压缩，方便调试
  },
  performance: { hints: false },
  stats: 'errors-warnings',
};
