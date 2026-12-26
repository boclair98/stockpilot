/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Node regression runner. */
// Exercise the production navigation JSX. No real timers, API or account access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const source = file => fs.readFileSync(path.join(root, file), 'utf8');
const jsx = (type, props) => ({type, props});
const runtime = {jsx, jsxs: jsx, Fragment: 'fragment'};
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === 'object' ? [tree, ...nodes(tree.props.children)] : [];
const links = tree => nodes(tree).filter(n => n.type === 'a');
const has = (tree, predicate) => nodes(tree).some(predicate);
const directory = '/?browse=all#market-rankings';
const icons = new Proxy({}, {get: (_, name) => String(name)});
function compile(text, imports, vars = {}) {
  const exports = {};
  const code = ts.transpileModule(text, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX}}).outputText;
  vm.runInNewContext(`(function(require,exports){${code}\n})`, vars)(name => {
    if (name === 'react/jsx-runtime') return runtime;
    if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
    return imports[name];
  }, exports);
  return exports;
}
function mobile(pathname = '/', hash = '', search = '') {
  let open = false;
  const followed = [];
  const {default: render} = compile(source('components/MobileServiceNav.tsx'), {
    react: {
      useState: () => [open, value => {open = typeof value === 'function' ? value(open) : value;}],
      useCallback: fn => fn, useEffect() {}, useSyncExternalStore: (_, read) => read(),
    },
    'next/link': {default: 'a'}, 'next/navigation': {usePathname: () => pathname},
    './WorkspaceControls': {default: 'WorkspaceControls'},
    '@/lib/dialog-focus': {useDialogFocus() {}}, 'lucide-react': icons,
    '@/lib/market-browse': {ALL_INSTRUMENTS_HREF: directory, followMarketBrowseLink: e => followed.push(e)},
    '@/lib/stock-comparison': compile(source('lib/stock-comparison.ts'), {}, {URLSearchParams}),
  }, {URLSearchParams,window:{location:{pathname,hash,search}}});
  return {render, followed};
}
const core = ['/#market-rankings', '/#favorite-board-title', '/#holdings', '/#decision-review'];
const extras = ['/learn', '/practice', '/league', '/growth', '/lounge', '/pricing'];
test('mobile keeps four primary destinations visible and the actual secondary sheet reachable', () => {
  const h = mobile('/', '#holdings');
  let tree = h.render();
  assert.deepEqual(links(tree).map(n => n.props.href), core);
  const fromComparison = mobile('/compare', '#compare-chart-title', '?items=KR:KRX:005930,US:NAS:AAPL&days=60&note=private');
  const watch = new URL(links(fromComparison.render())[1].props.href, 'https://fixture.test/');
  assert.equal(watch.hash, '#favorite-board-title');
  assert.equal(watch.searchParams.get('days'), '60');
  assert.equal(watch.searchParams.get('items'), 'KR:KRX:005930,US:NAS:AAPL');
  assert(!watch.searchParams.has('note'));
  assert.equal(links(mobile('/', '').render()).find(n => n.props['aria-current'] === 'page').props.href, core[0]);
  assert.equal(links(mobile('/compare', '').render())[0].props.href, core[0], 'Explicit market link takes priority over a saved watchlist home');
  assert.equal(links(tree).find(n => n.props['aria-current'] === 'page').props.href, '/#holdings');
  nodes(tree).find(n => n.props['aria-controls'] === 'mobile-menu-sheet').props.onClick();
  tree = h.render();
  const dialog = nodes(tree).find(n => n.props.role === 'dialog');
  assert(dialog && dialog.props['aria-modal']);
  const optional = links(dialog);
  const hrefs = optional.map(n => n.props.href);
  assert.deepEqual([...hrefs].sort(), [directory,'/compare','/notifications','/account-tools',...extras,'/support','/profile','/guide','/privacy','/terms'].sort());
  assert.equal(hrefs.some(href => core.includes(href)), false);
  assert(nodes(dialog).filter(n => n.type === 'h3').length >= 2);
  assert(has(dialog, n => n.type === 'WorkspaceControls'), 'Display preferences remain reachable from the mobile sheet');
  const folded = nodes(dialog).find(n => n.type === 'details' && has(n, item => item.props.href === '/lounge'));
  assert(folded && !folded.props.open, 'Non-core services are folded by default on mobile');
  optional.find(n => n.props.href === directory).props.onClick('local-click');
  assert.deepEqual(h.followed, ['local-click']);
  assert(!has(h.render(), n => n.props.role === 'dialog'));
});
test('operations pages remain outside the mobile consumer menu', () => {
  assert.equal(mobile('/operations/workers').render(), null);
});

// Render the unchanged enclosing desktop JSX, not a duplicated conditional
// from the implementation; expensive/private children are sentinels.
function desktop(className = 'workspace-secondary') {
  const file = 'components/TradingTerminal.tsx';
  const parsed = ts.createSourceFile(file, source(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const find = (node, predicate) => predicate(node) ? node : ts.forEachChild(node, child => find(child, predicate));
  const box = find(parsed, n => ts.isJsxElement(n) && n.openingElement.attributes.properties.some(a =>
    ts.isJsxAttribute(a) && a.name.text === 'className' && a.initializer?.text === className));
  assert(box, 'Secondary tool surface');
  const vars = {Link: 'a', focusSearch() {}, notify() {}, setEnvironmentOpen() {}, onSessionChange() {},
    feedConnected: false, marketQuoteTimes: {}, MARKET_LABELS: { KR: '국내', US: '미국' }};
  for (const tag of box.getText(parsed).matchAll(/<([A-Z]\w*)\b/g)) vars[tag[1]] ??= tag[1];
  const shortcut = className === 'replay-entry';
  const element = shortcut ? (ts.isParenthesizedExpression(box.parent) ? box.parent.parent : box.parent) : box;
  if (shortcut) assert(ts.isConditionalExpression(element), 'The practice shortcut belongs to the market');
  return compile(`export const render = (workspaceView, environmentOpen, authenticated, accountState='ready', isUS=false) => {
    const knownSession=authenticated, me=authenticated?{coders_id:"fixture"}:null;
    const portfolio={authenticated}, practiceHref=${declarationText('practiceHref')}; return ${element.getText(parsed)}; };`, {}, vars).render;
  function declarationText(name) {
    return find(parsed, n => ts.isVariableDeclaration(n) && n.name.getText(parsed) === name).initializer.getText(parsed);
  }
}
test('optional market tools only mount on an explicitly opened market panel', () => {
  const render = desktop();
  for (const type of ['KospiBenchmarkCard','SimulationControlCenter']) {
    assert(!has(render('MARKET', true, null), n => n.type === type));
    assert(has(render('MARKET', true, true), n => n.type === type && n.props.owner === 'fixture'));
  }
  for (const view of ['MARKET','WATCH','DETAIL','ASSETS','RECORDS']) {
    for (const open of [false, true]) {
      const visible = open && view === 'MARKET';
      const tree = render(view, open, false);
      for (const type of ['KospiBenchmarkCard','SimulationControlCenter']) assert.equal(has(tree, n => n.type === type), visible, `${type}: ${view}, ${open}`);
    }
  }
});
test('secondary services stay accessible behind one native disclosure and the market has one practice shortcut', () => {
  const render = desktop();
  const tree = render('MARKET', false, false);
  const block = desktop('workspace-account-extra')('MARKET', false, false);
  assert(block && !block.props.open && has(block, n => n.type === 'summary'));
  assert.deepEqual(links(block).map(n => n.props.href).sort(), [...extras].sort());
  assert(!links(tree).some(n => n.props.href === '/lounge'), 'Do not duplicate secondary routes on the market surface');
  const shortcut = desktop('replay-entry');
  assert.deepEqual(links(shortcut('MARKET', false, false)).map(n => n.props.href), ['/practice']);
  assert.deepEqual(links(shortcut('MARKET', false, true, 'ready', true)).map(n => n.props.href), ['/practice?symbol=AAPL']);
  assert(!shortcut('WATCH', false, false));
  assert(links(desktop('market-context-menu')('MARKET', false, false)).some(n => n.props.href === '/guide'));
});
