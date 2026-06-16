const fs = require("fs");
const s = fs.readFileSync(
  "C:/Users/Woontegra/Desktop/sifre_kasasi/dist/assets/index-BDNy4Udd.js",
  "utf8"
);
const m = [...s.matchAll(/children:"([^"]{3,120})"/g)];
const u = [...new Set(m.map((x) => x[1]))].sort();
console.log(u.filter((t) => /[^\x00-\x7F]/.test(t)).join("\n"));
