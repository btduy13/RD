// What JS regexes in js/core do on Vietnamese text, as reference for the Rust port.
const cases = {
  "/vãng lai/i on upper-case Vietnamese": /vãng lai/i.test("VÃNG LAI"),
  "/công ty/i on 'CÔNG TY'": /công ty/i.test("CÔNG TY"),
  "/\\bxanh\\b/ on 'xanhđ' (JS \\b is ASCII)": /\bxanh\b/.test("xanhđ"),
  "/\\bxanh\\b/u on 'xanhđ'": /\bxanh\b/u.test("xanhđ"),
  "/\\w+/ on 'Đông' match": ("Đông".match(/\w+/) || [""])[0],
  "removeAccents-like NFD+strip on 'Ơ' keeps ASCII": "Ơ".normalize("NFD").replace(/[̀-ͯ]/g, ""),
  "NFD strip leaves non-ASCII? (e.g. 'ð')": "ð".normalize("NFD").replace(/[̀-ͯ]/g, ""),
  "Math.round(-2.5)": Math.round(-2.5),
  "Math.round(2.5)": Math.round(2.5),
  "(1.005).toFixed(2)": (1.005).toFixed(2),
  "(2.5).toFixed(0)": (2.5).toFixed(0),
  "0.1+0.2 printed": String(0.1 + 0.2),
  "Math.round(1.15*100)/100": Math.round(1.15 * 100) / 100,
};
for (const [k, v] of Object.entries(cases)) console.log(`${k} => ${JSON.stringify(v)}`);
