// Writes extension/src/fonts.js: the two typefaces nearly all text is set in, as base64 inside a
// script. Read from their own files they arrive after the page is first laid out, and the page is
// then laid out a second time. Run again after changing either font file.
//   node tools/fonts.js [check]   check: only say whether the script matches the font files
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'extension');
const out = path.join(dir, 'src', 'fonts.js');
const line = (w) => `  '${w}-normal': '${fs.readFileSync(path.join(dir, 'fonts', `lato-${w}-normal.woff2`)).toString('base64')}',\n`;
const text = `// Made by tools/fonts.js from fonts/lato-400-normal.woff2 and fonts/lato-700-normal.woff2 (Lato, SIL
// Open Font License, see fonts/LICENSE-OFL.txt). Do not edit: change those files and run the tool.
globalThis.BSX = globalThis.BSX || {};
BSX.lato = {
${line('400')}${line('700')}};
`;
if (process.argv[2] === 'check') {
  const same = fs.existsSync(out) && fs.readFileSync(out, 'utf8').replace(/\r\n/g, '\n') === text;
  console.log(same ? 'fonts.js matches the font files' : 'fonts.js is out of date: run node tools/fonts.js');
  process.exit(same ? 0 : 1);
}
fs.writeFileSync(out, text);
