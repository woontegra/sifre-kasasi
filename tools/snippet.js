const fs = require("fs");
const s = fs.readFileSync(
  "C:/Users/Woontegra/Desktop/sifre_kasasi/dist-electron/main.js",
  "utf8"
);
const b = s.indexOf('Ts="Kategorisiz"');
console.log(s.slice(b, b + 1200));
