'use strict';
// Local testing: node tools/decrypt-result.js out/result.enc out/USACE_Webmap.PDF  (or out/error.enc to print the error)
const fs = require('fs');
const { decrypt } = require('../src/crypto');
const plain = decrypt(process.env.WEBMAP_KEY, fs.readFileSync(process.argv[2], 'utf8'));
if (process.argv[3]) fs.writeFileSync(process.argv[3], plain); else process.stdout.write(plain.toString('utf8') + '\n');
