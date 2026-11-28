'use strict';
const el = id => document.getElementById(id);
const labels = { degree: 'Degree', branch: 'Branch', graduationYear: 'Graduation year', cgpa: 'CGPA' };
const names = Object.keys(labels);
const history = [];
let cursor = 0;
let working = false;
let freeView;
let activeTab = 'demo';
let resultsLoaded = false;
const tabButtons = [...document.querySelectorAll('[data-tab]')];
const stepButtons = Array.from({ length: 8 }, (_, index) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = String(index + 1);
  button.setAttribute('aria-label', 'Step ' + (index + 1));
  button.disabled = true;
  button.addEventListener('click', () => go(index + 1));
  el('steps').append(button);
  return button;
});

const node = (tag, text, className) => {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
};
const current = () => freeView ?? history[cursor - 1];

function renderControls() {
  el('back').disabled = working || cursor <= 1;
  el('next').disabled = working || cursor === 8;
  el('reset').disabled = working;
  for (const control of document.querySelectorAll('#free-play button, #free-play input, [data-tab]')) control.disabled = working;
  el('try-revoke').disabled = working || freeView?.verification?.reason === 'REVOKED';
  document.body.setAttribute('aria-busy', String(working));
  stepButtons.forEach((button, index) => {
    button.disabled = working || index + 1 > history.length;
    if (index + 1 === cursor) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
}

async function api(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Request failed.');
  return data;
}

async function run(action) {
  if (working) return;
  working = true;
  el('error').hidden = true;
  renderControls();
  try { await action(); }
  catch (error) {
    el('error').textContent = error.message;
    el('error').hidden = false;
  } finally {
    working = false;
    renderControls();
  }
}

function renderCredential(view) {
  const { credential, presentation } = view;
  el('no-credential').hidden = Boolean(credential);
  el('credential').hidden = !credential;
  if (!credential) return;
  el('wallet-claims').replaceChildren();
  el('received-claims').replaceChildren();
  for (const name of names) {
    const value = String(credential.claims[name]);
    const shared = presentation?.revealed.includes(name);
    const wallet = node('div');
    wallet.append(node('dt', labels[name]), node('dd', value));
    el('wallet-claims').append(wallet);
    const receipt = node('div');
    receipt.append(node('dt', labels[name]));
    if (shared) {
      const dd = node('dd', undefined, 'shared');
      dd.append(document.createTextNode(String(presentation.values[name]) + ' '), node('span', '· Shared', 'shared-tag'));
      receipt.append(dd);
    } else if (presentation) {
      const dd = node('dd', undefined, 'private');
      const blur = node('span', '••••', 'blurred');
      blur.setAttribute('aria-hidden', 'true');
      dd.append(blur, document.createTextNode(' 🔒 stays with holder'));
      receipt.append(dd);
    } else receipt.append(node('dd', 'Not sent', 'muted'));
    el('received-claims').append(receipt);
  }
  el('holder-id').hidden = !presentation;
  el('holder-id').title = credential.holderDid;
  el('metadata').title = [credential.issuer, credential.validFrom, credential.validUntil, 'Index ' + credential.statusIndex].join('\n');
}

function renderVerification(verification) {
  el('waiting').hidden = Boolean(verification);
  el('verification').hidden = !verification;
  if (!verification) return;
  const verdict = el('verdict');
  verdict.classList.toggle('fail', !verification.valid);
  verdict.replaceChildren(document.createTextNode(verification.valid ? '✓ Valid credential' : verification.reason));
  if (!verification.valid) verdict.append(node('small', verification.checks.find(check => check.status === 'fail').detail));
  const items = verification.checks.map((check, index) => {
    const item = node('li', undefined, 'check ' + check.status);
    item.style.animationDelay = index * 90 + 'ms';
    item.title = check.detail;
    item.append(node('span', { pass: '✓', fail: '✕', skipped: '—' }[check.status]),
      document.createTextNode(check.name), node('em', check.status === 'skipped' ? 'Skipped' : ''));
    return item;
  });
  el('checks').replaceChildren(...items);
}

const glossary = {
  DID: 'An identifier linked to a key that can sign or verify a proof.',
  'Verifiable Credential': 'A signed digital record, such as a university degree.',
  CID: 'An identifier derived from the contents of a file.',
  Bitstring: 'A list of bits. A set bit marks a credential as revoked here.',
  Nonce: 'A fresh challenge that makes an old proof fail a new request.',
  'Selective disclosure': 'Sharing chosen fields while keeping the other fields private.',
};
for (const [term, definition] of Object.entries(glossary)) {
  const tooltip = node('abbr', term);
  tooltip.tabIndex = 0;
  tooltip.dataset.tip = definition;
  tooltip.setAttribute('aria-label', term + '. ' + definition);
  el('glossary').append(tooltip);
}

const svg = 'http://www.w3.org/2000/svg';
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function renderDiagram(view) {
  el('edge-dots').replaceChildren();
  for (const n of document.querySelectorAll('[data-node]')) n.classList.toggle('active', view.activeNodes.includes(n.dataset.node));
  for (const edge of document.querySelectorAll('[data-edge]')) {
    const active = view.activeEdges.includes(edge.dataset.edge);
    edge.classList.toggle('active', active);
    if (!active || reducedMotion.matches) continue;
    const dot = document.createElementNS(svg, 'circle');
    dot.setAttribute('r', '4.5');
    const motion = document.createElementNS(svg, 'animateMotion');
    motion.setAttribute('path', edge.getAttribute('d'));
    motion.setAttribute('dur', '1.65s');
    motion.setAttribute('repeatCount', 'indefinite');
    dot.append(motion);
    el('edge-dots').append(dot);
    motion.beginElement();
  }
}

const format = value => Number(value).toLocaleString('en-US');
const short = value => value.length > 22 ? value.slice(0, 13) + '…' + value.slice(-6) : value;
function renderChain(view) {
  const { authorities, trustedIssuers, statusCid } = view.chain;
  const voteCount = authorities.filter(authority => authority.voted).length;
  const votes = authorities.map((authority, index) => {
    const dot = node('span', '', 'vote-dot' + (authority.voted ? ' voted' : ''));
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', 'Authority ' + (index + 1) + (authority.voted ? ' voted' : ' has not voted'));
    dot.title = authority.address;
    return dot;
  });
  el('votes').replaceChildren(...votes, node('span', voteCount + ' / ' + authorities.length, 'vote-count'));
  el('trusted').replaceChildren(...(trustedIssuers.length ? trustedIssuers.map(address => {
    const item = node('li');
    const code = node('code', short(address));
    code.title = address;
    item.append(code);
    return item;
  }) : [node('li', 'None', 'muted')]));
  el('cid').textContent = statusCid ? short(statusCid) : '—';
  el('cid').title = statusCid;
  el('tx-log').replaceChildren(...view.txs.map(tx => node('li', tx.name + ' · ' + format(tx.gas) + ' gas')));
}

function renderBits(view) {
  const { first, total, bits } = view.statusWindow;
  const index = view.credential?.statusIndex;
  el('bit-caption').textContent = format(bits.length) + ' of ' + format(total) + ' bits';
  const selectedRevoked = index !== undefined && bits[index - first];
  const message = index === undefined ? 'No credential selected' : 'Index ' + index + (selectedRevoked ? ' · Revoked' : ' · Clear');
  el('bit-state').textContent = message;
  el('bit-state').classList.toggle('is-revoked', Boolean(selectedRevoked));
  el('bit-grid').setAttribute('aria-label', 'Bits ' + first + ' through ' + (first + bits.length - 1) + '. ' + message);
  el('bit-grid').replaceChildren(...bits.map((value, offset) => {
    const bit = node('span', undefined, 'bit' + (first + offset === index ? ' selected' : '') + (value ? ' revoked' : ''));
    bit.title = 'Index ' + (first + offset) + (value ? ' · Revoked' : ' · Clear');
    return bit;
  }));
}

function render() {
  const view = current();
  if (!view) return;
  el('progress-label').textContent = 'Step ' + view.step + ' of 8 · ' + view.title;
  el('free-play').hidden = activeTab !== 'demo' || cursor !== 8;
  el('step-label').textContent = view.free ? 'Free-play' : 'Step ' + view.step;
  el('step-title').textContent = view.free ? 'Try a fresh credential' : view.title;
  el('plain').textContent = view.free ? 'Choose the claims you want to send. The verifier checks the new presentation.' : view.plain;
  el('why').textContent = view.free ? 'Each new try gets its own status index.' : view.why;
  el('say').textContent = view.say;
  renderDiagram(view);
  renderChain(view);
  renderBits(view);
  renderCredential(view);
  renderVerification(view.verification);
}

function go(number) {
  if (working || number < 1 || number > 8) return;
  run(async () => {
    if (!history[number - 1]) history[number - 1] = await api('/api/step/' + number, {});
    cursor = number;
    freeView = undefined;
    activate('demo');
    render();
  });
}

function reset() {
  run(async () => {
    const first = await api('/api/reset', {});
    history.splice(0, history.length, first);
    cursor = 1;
    freeView = undefined;
    for (const control of document.querySelectorAll('#free-play input')) control.checked = control.defaultChecked;
    activate('demo');
    render();
  });
}

function svgElement(name, attributes, content) {
  const element = document.createElementNS(svg, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  if (content !== undefined) element.textContent = content;
  return element;
}

function table(data, caption) {
  const item = node('table');
  if (caption) item.append(node('caption', caption));
  const head = node('thead');
  const header = node('tr');
  for (const name of data.headers) {
    const cell = node('th', name);
    cell.scope = 'col';
    header.append(cell);
  }
  head.append(header);
  const body = node('tbody');
  for (const values of data.rows) {
    const row = node('tr');
    for (const value of values) row.append(node('td', /^\d{4,}$/.test(value) ? format(value) : value));
    body.append(row);
  }
  item.append(head, body);
  return item;
}

function renderResults(data) {
  el('gas-title').textContent = data.title;
  const chart = svgElement('svg', { viewBox: '0 0 840 ' + (data.methods.length * 96 + 26), role: 'img',
    'aria-label': data.methods.map(method => method.name + ': ' + format(method.gas) + ' gas').join('. ') });
  const max = Math.max(...data.methods.map(method => method.gas));
  data.methods.forEach((method, i) => {
    const y = i * 96 + 20;
    const status = /status list/i.test(method.name);
    chart.append(svgElement('text', { x: 5, y: y + 13 }, method.name));
    chart.append(svgElement('rect', { x: 5, y: y + 25, width: 660 * method.gas / max, height: 26, rx: 3,
      class: status ? 'bar' : 'bar baseline' }));
    chart.append(svgElement('text', { x: 680, y: y + 44 }, format(method.gas)));
  });
  el('gas-chart').replaceChildren(chart);
  el('ratios').replaceChildren(...data.ratios.map(item => {
    const card = node('div', undefined, 'ratio');
    card.append(node('strong', item.ratio.toFixed(1) + '×'), node('span', item.name + ' ÷ status-list gas'));
    return card;
  }));
  el('write-table').replaceChildren(node('h2', data.cid.title), table(data.cid));
  el('size-table').replaceChildren(...(data.sizes ? [node('h2', data.sizes.title), table(data.sizes)] : []));
  el('latency-tables').replaceChildren(node('h2', 'Verification latency'),
    ...data.latency.map(entry => table(entry, /\((.*?)\)/.exec(entry.title)?.[1])),
    ...(data.latency.length && data.latency.every(entry => entry.close)
      ? [node('p', 'No meaningful difference locally; network cost is future work.', 'muted')] : []));
}

function activate(tab) {
  activeTab = tab;
  for (const button of tabButtons) {
    const active = button.dataset.tab === tab;
    button.classList.toggle('selected', active);
    button.setAttribute('aria-pressed', String(active));
    el(button.dataset.tab).hidden = !active;
  }
  el('free-play').hidden = tab !== 'demo' || cursor !== 8;
}

for (const button of tabButtons) button.addEventListener('click', () => {
  const tab = button.dataset.tab;
  if (tab !== 'results' || resultsLoaded) { activate(tab); return; }
  run(async () => {
    renderResults(await api('/api/results'));
    resultsLoaded = true;
    activate(tab);
  });
});

async function prepareTrial() {
  const reveal = [...document.querySelectorAll('#reveal input:checked')].map(control => control.value);
  await api('/api/issue', {});
  return api('/api/present', { reveal });
}

el('try-verify').addEventListener('click', () => run(async () => {
  await prepareTrial();
  freeView = await api('/api/verify', { tamper: el('tamper').checked });
  render();
}));
el('try-revoke').addEventListener('click', () => run(async () => {
  if (!freeView) await prepareTrial();
  freeView = await api('/api/revoke', {});
  render();
}));

el('back').addEventListener('click', () => go(cursor - 1));
el('next').addEventListener('click', () => go(cursor + 1));
el('reset').addEventListener('click', reset);
document.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.target.matches('input, textarea, select, [contenteditable]')) return;
  const key = event.key.toLowerCase();
  if (key === 'arrowright') go(cursor + 1);
  else if (key === 'arrowleft') go(cursor - 1);
  else if (key === 'r') reset();
  else if (key === 'p') el('notes').hidden = !el('notes').hidden;
  else return;
  event.preventDefault();
});
go(1);
