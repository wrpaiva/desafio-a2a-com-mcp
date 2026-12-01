// Compara a FORMA (caminhos de chaves + tipos) de uma resposta capturada com o exemplo do wire.
// Uso: node compare.mjs <capturado.json> <exemplos/wire/NN.json>
import { readFileSync } from 'node:fs';

const [, , capt, wire] = process.argv;
const a = JSON.parse(readFileSync(capt, 'utf8'));
const b = JSON.parse(readFileSync(wire, 'utf8')).response.body;

function formas(v, p = '$', out = new Map()) {
  if (Array.isArray(v)) {
    out.set(p, `array(${v.length ? '' : 'vazio'})`);
    v.forEach((x) => formas(x, `${p}[]`, out));
  } else if (v && typeof v === 'object') {
    out.set(p, 'object');
    for (const [k, x] of Object.entries(v)) formas(x, `${p}.${k}`, out);
  } else {
    // valores enumerados importam; ids e textos livres so pelo tipo
    const enumerado = /\.(state|role|name|jsonrpc|protocolBinding|protocolVersion)$/.test(p);
    const atual = out.get(p);
    const val = enumerado ? `${typeof v}=${JSON.stringify(v)}` : typeof v;
    out.set(p, atual && atual !== val ? `${atual}|${val}` : val);
  }
  return out;
}
const fa = formas(a);
const fb = formas(b);
let difs = 0;
for (const [p, t] of fb) {
  if (!fa.has(p)) { console.log(`FALTA   ${p} (wire: ${t})`); difs++; }
  else if (fa.get(p) !== t && !t.startsWith('array') && !t.includes('=')) { console.log(`TIPO    ${p} wire=${t} capt=${fa.get(p)}`); difs++; }
}
for (const [p, t] of fa) if (!fb.has(p)) { console.log(`SOBRA   ${p} (capt: ${t})`); difs++; }
for (const [p, t] of fb) if (t.includes('=') && fa.has(p) && !fa.get(p).split('|').every((x) => t.split('|').includes(x))) { console.log(`VALOR   ${p} wire=${t} capt=${fa.get(p)}`); }
console.log(difs === 0 ? 'OK: mesma forma do wire (ids/textos livres comparados so por tipo)' : `${difs} diferenca(s) de forma`);
