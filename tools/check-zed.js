#!/usr/bin/env node
// check-zed.js -- static checks of editors/zed, without a Zed installation.
//
//   node tools/check-zed.js <delphi13.wasm> <dfm.wasm>
//
// The .wasm files are the grammars at the revisions pinned in extension.toml
// (Zed builds them into <extension>/grammars/). Needs web-tree-sitter.
// Checks: versions agree; every query compiles; only capture names Zed
// documents; the colour a name ends up with (Zed lets the LAST match win).

const fs = require('fs');
const path = require('path');
const Parser = require('web-tree-sitter');

const ZED = process.env.ZED_DIR || path.resolve(__dirname, '..', 'editors', 'zed');
const read = (f) => fs.readFileSync(path.join(ZED, f), 'utf8');
let failed = 0;
const check = (ok, text) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + text);
  if (!ok) failed++;
};

const KNOWN = {
  'highlights.scm': 'attribute boolean comment comment.doc constant constant.builtin constructor embedded emphasis emphasis.strong enum function hint keyword label link_text link_uri number operator predictive preproc primary property punctuation punctuation.bracket punctuation.delimiter punctuation.list_marker punctuation.special string string.escape string.regex string.special string.special.symbol tag tag.doctype text.literal title type type.builtin variable variable.special variable.parameter variant',
  'brackets.scm': 'open close',
  'outline.scm': 'name item context context.extra annotation',
  'indents.scm': 'indent start end outdent',
  'injections.scm': 'injection.language injection.content content',
  'textobjects.scm': 'function.around function.inside class.around class.inside comment.around comment.inside',
};

const SAMPLE = [
  'unit U;', 'interface', 'type', '  TFoo = class', '    procedure Bar;', '  end;',
  'var', '  Count: Integer;', 'implementation', 'procedure TFoo.Bar;', 'begin', 'end;', 'end.', '',
].join('\r\n');

(async () => {
  const wasm = process.argv.slice(2);
  if (wasm.length !== 2) {
    console.error('usage: node tools/check-zed.js <delphi13.wasm> <dfm.wasm>');
    process.exit(2);
  }

  const ext = /^version = "([^"]+)"/m.exec(read('extension.toml'))[1];
  const crate = /^version = "([^"]+)"/m.exec(read('Cargo.toml'))[1];
  check(ext === crate, `extension.toml ${ext} == Cargo.toml ${crate}`);

  // Toggle comment removes the longest prefix that matches: without '/// ' a doc
  // comment line is left as a lone '/'. The first entry is the one Zed adds.
  const prefixes = (/^line_comments = \[(.*)\]/m.exec(read('languages/delphi/config.toml')) || [, ''])[1];
  check(prefixes.startsWith('"// "') && prefixes.includes('"/// "'), `delphi line_comments "// " first, and "/// ": ${prefixes}`);

  await Parser.init();
  const langs = { delphi: await Parser.Language.load(wasm[0]), dfm: await Parser.Language.load(wasm[1]) };
  const queries = {};
  for (const [dir, lang] of Object.entries(langs)) {
    for (const file of fs.readdirSync(path.join(ZED, 'languages', dir)).filter((f) => f.endsWith('.scm'))) {
      const label = `${dir}/${file}`;
      try {
        const q = lang.query(read(`languages/${label}`));
        queries[label] = q;
        const known = new Set((KNOWN[file] || '').split(' '));
        const bad = q.captureNames.filter((n) => !n.startsWith('_') && !known.has(n) && !(file === 'indents.scm' && n.startsWith('start.')));
        check(bad.length === 0, `${label} compiles, captures known ${bad.join(' ')}`);
      } catch (e) {
        check(false, `${label}: ${e.message}`);
      }
    }
  }

  const parser = new Parser();
  parser.setLanguage(langs.delphi);
  const tree = parser.parse(SAMPLE);
  check(!tree.rootNode.hasError, 'sample parses');
  const winner = new Map();
  for (const m of queries['delphi/highlights.scm'].matches(tree.rootNode)) {
    for (const c of m.captures) {
      const at = c.node.startIndex + ':' + c.node.endIndex;
      if (!winner.has(at) || winner.get(at).pattern <= m.pattern) winner.set(at, { pattern: m.pattern, name: c.name });
    }
  }
  const colour = (after, word, want) => {
    const start = SAMPLE.indexOf(word, SAMPLE.indexOf(after));
    const got = (winner.get(start + ':' + (start + word.length)) || {}).name;
    check(got === want, `${after.trim()} -> ${word}: ${got}, wanted ${want}`);
  };
  colour('  TFoo = class', 'TFoo', 'type');
  colour('    procedure Bar', 'Bar', 'function');
  colour('  Count', 'Integer', 'type');
  colour('procedure TFoo.Bar', 'Bar', 'function');

  console.log(failed ? `${failed} FAILED` : 'ALL PASS');
  process.exit(failed ? 1 : 0);
})();
