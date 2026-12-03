// Uji record_material_purchase + void (trigger lama) di dalam BEGIN ... ROLLBACK. TIDAK tersimpan.
import pg from 'pg'
import { readFileSync } from 'node:fs'
const c = new pg.Client({ connectionString: process.env.DB_URL }); await c.connect()
const q = (s, p) => c.query(s, p).then(r => r.rows)
let ok = 0, fail = 0
const check = (name, cond, info = '') => { cond ? ok++ : fail++; console.log(`${cond ? 'OK  ' : 'GAGAL'} ${name}${info ? '  ' + info : ''}`) }
await c.query('BEGIN')
try {
  await c.query(readFileSync('db/2026-12-03_material_purchase_server.sql', 'utf8'))
  const [m] = await q(`select id, name, coalesce(total_qty_purchased,0)::float tq, coalesce(total_cost_purchased,0)::float tc from materials where coalesce(total_qty_purchased,0) > 0 order by name limit 1`)
  const get = async () => (await q(`select coalesce(total_qty_purchased,0)::float tq, coalesce(total_cost_purchased,0)::float tc, avg_cost::float a, unit_cost::float u from materials where id=$1`, [m.id]))[0]
  console.log(`Bahan uji: ${m.name} (total ${m.tq} / Rp${m.tc})\n`)

  await q(`select record_material_purchase('OP-A',$1,1000,25,'TEST-PO')`, [m.id])
  let r = await get()
  const expA = (m.tc + 25000) / (m.tq + 1000)
  check('pembelian 1000 x 25 -> total & rata-rata dihitung server', r.tq === m.tq + 1000 && Math.abs(r.tc - (m.tc + 25000)) < 1e-6 && Math.abs(r.a - expA) < 1e-9 && Math.abs(r.u - expA) < 1e-9, `avg ${r.a.toFixed(4)}`)

  await q(`select record_material_purchase('OP-A',$1,1000,25,'TEST-PO')`, [m.id])
  check('kirim ulang operasi sama -> tidak ditambah dua kali', (await get()).tq === m.tq + 1000)

  // Skenario Telur: pembelian salah ketik lalu VOID (trigger lama) lalu pembelian ulang
  await c.query(`insert into purchases select (jsonb_populate_record(null::purchases, to_jsonb(p) || jsonb_build_object('id','TEST-PO-BAD','status','received','store_id','store-gudang-malang','po_number','TEST-BAD'))).* from purchases p limit 1`)
  await c.query(`insert into purchase_items (id, purchase_id, material_id, qty, unit_cost, subtotal) values ('TEST-PI-BAD','TEST-PO-BAD',$1,30000,24500,735000000)`, [m.id])
  await q(`select record_material_purchase('OP-BAD',$1,30000,24500,'TEST-PO-BAD')`, [m.id])
  const bad = await get()
  await c.query(`update purchases set status='voided' where id='TEST-PO-BAD'`)
  const afterVoid = await get()
  check('salah ketik lalu VOID -> total kembali seperti sebelum', Math.abs(afterVoid.tc - (m.tc + 25000)) < 1e-3 && afterVoid.tq === m.tq + 1000, `avg salah ${bad.a.toFixed(1)} -> setelah void ${afterVoid.a.toFixed(4)}`)

  await q(`select record_material_purchase('OP-GOOD',$1,30000,24.5,'TEST-PO-GOOD')`, [m.id])
  r = await get()
  check('pembelian ulang yg benar SETELAH void -> Rp735 jt TIDAK masuk lagi', Math.abs(r.tc - (m.tc + 25000 + 735000)) < 1e-3 && r.tq === m.tq + 31000, `avg ${r.a.toFixed(4)}`)

  const before0 = await get()
  await q(`select record_material_purchase('OP-ZERO',$1,10,0,null)`, [m.id])
  check('harga 0 -> tidak mengubah apa pun', JSON.stringify(await get()) === JSON.stringify(before0))
} catch (e) { fail++; console.log('ERROR:', e.message) }
finally { await c.query('ROLLBACK'); console.log(`\nROLLBACK selesai. Hasil: ${ok} OK, ${fail} GAGAL`); await c.end() }
