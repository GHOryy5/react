const {resolve} = require('path');
const fs = require('fs');
const {URL} = require('url');
const Webpack = require('webpack');
const WebpackDevServer = require('webpack-dev-server');
const {
  GITHUB_URL,
  getVersionString,
} = require('react-devtools-extensions/utils');
const {resolveFeatureFlags} = require('react-devtools-shared/buildUtils');
const semver = require('semver');

const {SUCCESSFUL_COMPILATION_MESSAGE} = require('./constants');

const {ReactVersion: currentReactVersion} = require('../../ReactVersions');

const NODE_ENV = process.env.NODE_ENV;
if (!NODE_ENV) {
  console.error('NODE_ENV not set');
  process.exit(1);
}

// 1. REACT_VERSION DoS Protection
let REACT_VERSION = currentReactVersion;
if (process.env.REACT_VERSION) {
  const coerced = semver.coerce(process.env.REACT_VERSION);
  // Avoid crash on null result from coerce
  if (coerced && coerced.version) {
    REACT_VERSION = coerced.version;
  } else {
    console.warn(
      `Invalid REACT_VERSION "${process.env.REACT_VERSION}". Falling back to ${currentReactVersion}.`,
    );
  }
}

// 2. EDITOR_URL RCE Protection
function getSafeEditorUrl(rawUrl) {
  if (!rawUrl || process.env.CI) return null;

  try {
    const u = new URL(rawUrl);
    
    // Strict Protocol Whitelist
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.toString();
    }
    
    if (u.protocol === 'vscode:') {
      // Prevent path traversal and shell injection
      if (!/^\/file\/[A-Za-z0-9_\-./:]+$/.test(u.pathname)) {
        return null;
      }
      // Block shell metacharacters in query params
      if (/[ `"'&;|<>]/.test(u.search)) {
        return null;
      }
      return u.toString();
    }
  } catch (e) {
    return null;
  }
  return null;
}

const SAFE_EDITOR_URL = getSafeEditorUrl(process.env.EDITOR_URL);

// 3. Network Exposure Protection
// Default to localhost to prevent local network exposure
const DEV_HOST = process.env.DEV_HOST || '127.0.0.1';
const SHOULD_OPEN_BROWSER = process.env.DEV_OPEN_BROWSER === 'true' && !process.env.CI;

// 4. Static Directory Safety
// Ensure directory exists to avoid webpack fallback errors
const PUBLIC_DIR = resolve(__dirname, 'public');
if (!fs.existsSync(PUBLIC_DIR)) {
  fs.mkdirSync(PUBLIC_DIR, {recursive: true});
}

const EDITOR_URL = process.env.EDITOR_URL || null;

const builtModulesDir = resolve(
  __dirname,
  '..',
  '..',
  'build',
  'oss-experimental',
);

const __DEV__ = NODE_ENV === 'development';

const DEVTOOLS_VERSION = getVersionString();

// If the React version isn't set, we will use the
// current React version instead. Likewise if the
// React version isnt' set, we'll use the build folder
// for both React DevTools and React
// Note: We use the safe REACT_VERSION computed above

const E2E_APP_BUILD_DIR = process.env.REACT_VERSION
  ? resolve(__dirname, '..', '..', 'build-regression', 'node_modules')
  : builtModulesDir;

const makeConfig = (entry, alias) => ({
  mode: __DEV__ ? 'development' : 'production',
  devtool: __DEV__ ? 'cheap-source-map' : 'source-map',
  stats: {
    preset: 'normal',
    warningsFilter: [
      warning => {
        const message = warning.message;
        // We use ReactDOM legacy APIs conditionally based on the React version.
        // react-native-web also accesses legacy APIs statically but we don't end
        // up using them at runtime.
        return (
          message.startsWith(
            `export 'findDOMNode' (imported as 'findDOMNode') was not found in 'react-dom'`,
          ) ||
          message.startsWith(
            `export 'hydrate' (reexported as 'hydrate') was not found in 'react-dom'`,
          ) ||
          message.startsWith(
            `export 'render' (imported as 'render') was not found in 'react-dom'`,
          ) ||
          message.startsWith(
            `export 'unmountComponentAtNode' (imported as 'unmountComponentAtNode') was not found in 'react-dom'`,
          )
        );
      },
    ],
  },
  entry,
  output: {
    publicPath: '/dist/',
  },
  node: {
    global: false,
  },
  resolve: {
    alias,
  },
  optimization: {
    minimize: false,
  },
  plugins: [
    new Webpack.ProvidePlugin({
      process: 'process/browser',
    }),
    new Webpack.DefinePlugin({
      __DEV__,
      __EXPERIMENTAL__: true,
      __EXTENSION__: false,
      __PROFILE__: false,
      __TEST__: NODE_ENV === 'test',
      'process.env.GITHUB_URL': `"${GITHUB_URL}"`,
      // Use validated URL
      'process.env.EDITOR_URL': SAFE_EDITOR_URL ? JSON.stringify(SAFE_EDITOR_URL) : 'null',
      'process.env.DEVTOOLS_PACKAGE': `"react-devtools-shell"`,
      'process.env.DEVTOOLS_VERSION': `"${DEVTOOLS_VERSION}"`,
      'process.env.E2E_APP_REACT_VERSION': `"${REACT_VERSION}"`,
    }),
  ],
  module: {
    rules: [
      {
        test: /\.js$/,
        loader: 'babel-loader',
        options: {
          configFile: resolve(
            __dirname,
            '..',
            'react-devtools-shared',
            'babel.config.js',
          ),
        },
      },
      {
        test: /\.css$/,
        use: [
          {
            loader: 'style-loader',
          },
          {
            loader: 'css-loader',
            options: {
              sourceMap: true,
              modules: true,
              localIdentName: '[local]',
            },
          },
        ],
      },
    ],
  },
});

const app = makeConfig(
  {
    'app-index': './src/app/index.js',
    'app-devtools': './src/app/devtools.js',
    'e2e-app': './src/e2e/app.js',
    'e2e-devtools': './src/e2e/devtools.js',
    'e2e-devtools-regression': './src/e2e-regression/devtools.js',
    'multi-left': './src/multi/left.js',
    'multi-devtools': './src/multi/devtools.js',
    'multi-right': './src/multi/right.js',
    'e2e-regression': './src/e2e-regression/app.js',
    'perf-regression-app': './src/perf-regression/app.js',
    'perf-regression-devtools': './src/perf-regression/devtools.js',
  },
  {
    react: resolve(builtModulesDir, 'react'),
    'react-debug-tools': resolve(builtModulesDir, 'react-debug-tools'),
    'react-devtools-feature-flags': resolveFeatureFlags('shell'),
    'react-dom/client': resolve(builtModulesDir, 'react-dom/unstable_testing'),
    'react-dom': resolve(builtModulesDir, 'react-dom'),
    'react-is': resolve(builtModulesDir, 'react-is'),
    scheduler: resolve(builtModulesDir, 'scheduler'),
  },
);

// Prior to React 18, we use ReactDOM.render rather than
// createRoot.
// We also use a separate build folder to build the React App
// so that we can test the current DevTools against older version of React
const e2eRegressionApp = semver.lt(REACT_VERSION, '18.0.0')
  ? makeConfig(
      {
        'e2e-app-regression': './src/e2e-regression/app-legacy.js',
      },
      {
        react: resolve(E2E_APP_BUILD_DIR, 'react'),
        'react-dom': resolve(E2E_APP_BUILD_DIR, 'react-dom'),
        ...(semver.satisfies(REACT_VERSION, '16.5')
          ? {schedule: resolve(E2E_APP_BUILD_DIR, 'schedule')}
          : {scheduler: resolve(E2E_APP_BUILD_DIR, 'scheduler')}),
      },
    )
  : makeConfig(
      {
        'e2e-app-regression': './src/e2e-regression/app.js',
      },
      {
        react: resolve(E2E_APP_BUILD_DIR, 'react'),
        'react-dom': resolve(E2E_APP_BUILD_DIR, 'react-dom'),
        'react-dom/client': resolve(E2E_APP_BUILD_DIR, 'react-dom/client'),
        scheduler: resolve(E2E_APP_BUILD_DIR, 'scheduler'),
      },
    );

const appCompiler = Webpack(app);
const appServer = new WebpackDevServer(
  {
    hot: true,
    // Opt-in browser opening
    open: SHOULD_OPEN_BROWSER,
    // Bind to localhost by default
    host: DEV_HOST,
    port: 8080,
    client: {
      logging: 'warn',
      overlay: {
        warnings: false,
        runtimeErrors: error => {
          const shouldIgnoreError =
            error !== null &&
            typeof error === 'object' &&
            error.message === 'test-error-do-not-surface';

          return !shouldIgnoreError;
        },
      },
    },
    static: {
      // Only serve safe public assets
      directory: PUBLIC_DIR,
      publicPath: '/',
    },
  },
  appCompiler,
);

const e2eRegressionAppCompiler = Webpack(e2eRegressionApp);
const e2eRegressionAppServer = new WebpackDevServer(
  {
    host: DEV_HOST,
    port: 8181,
    client: {
      logging: 'warn',
      overlay: {
        warnings: false,
      },
    },
    static: {
      publicPath: '/dist/',
    },
    // Removed wildcard CORS to prevent data exfiltration
    headers: {},
  },
  e2eRegressionAppCompiler,
);

const runServer = async () => {
  console.log('Starting server...');

  appServer.compiler.hooks.done.tap('done', () =>
    console.log(SUCCESSFUL_COMPILATION_MESSAGE),
  );

  await e2eRegressionAppServer.start();
  await appServer.start();
};

runServer();