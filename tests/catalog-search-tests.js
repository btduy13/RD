'use strict';

// Staff reported "Ống nóng ppr dn 25 *4.2 mm (ond254.2)" could not be found in the
// voucher product picker. The catalog row is "Ống nóng PPR DN25 x 4.2m Kháng UV"
// (OND254.2UV); a literal substring search missed every natural spelling of it.
const assert = require('assert');
const { searchCatalog } = require('../js/core/catalog-search.js');

const products = [
  { id: 'OND254.2UV', name: 'Ống nóng PPR DN25 x 4.2m Kháng UV' },
  { id: 'OND2542PL', name: 'Ống nóng PPR PIPELIFE 25X4.2mm PN20' },
  { id: 'OND25DEN', name: 'Ống  nóng PP-R Ø 25 x 4.2mm đen' },
  { id: 'OND25BM', name: 'Ống  nóng PP-R Ø 25 x 4,2mm PP-R BM' },
  { id: 'OLBMD34', name: 'Ống lạnh BM Ø 34x2mm' },
  { id: 'K25G', name: 'Keo dán ống BM 25gr' }
];
const text = (p) => `${p.name} ${p.id}`;
const ids = (query) => searchCatalog(products, query, text).map((p) => p.id);

function first(query, expectedId) {
  const got = ids(query);
  assert.equal(got[0], expectedId, `"${query}" → ${JSON.stringify(got)}`);
}

// Spellings staff actually type.
first('Ống nóng ppr dn 25 *4.2 mm (ond254.2)', 'OND254.2UV');
first('ong nong ppr dn25', 'OND254.2UV');
first('dn 25 4.2', 'OND254.2UV');
first('ond254.2', 'OND254.2UV');
first('ond2542', 'OND2542PL');
first('25x4.2 den', 'OND25DEN');
first('ong nong 25 4,2 bm', 'OND25BM');

// Re-focusing a line that already holds the picked "name (id)" value must still list it.
first('Ống nóng PPR DN25 x 4.2m Kháng UV (OND254.2UV)', 'OND254.2UV');

// Every token present ranks above a partial match, and unrelated items stay out.
assert.ok(!ids('ong nong 25').includes('OLBMD34'));
assert.deepEqual(ids('keo dan'), ['K25G']);
assert.deepEqual(ids('zzzz'), []);
assert.deepEqual(ids(' '), []);

// Limit is honoured.
assert.equal(searchCatalog(products, 'ong', text, 2).length, 2);

console.log('All catalog-search tests passed');
