#!/usr/bin/env node
/**
 * FSM CATALOG SEED - Inventory Checklist for Calibration Tools and Equipment 2026
 *
 * Inserts the 70 BTVTeD-FSM (Kitchen Lab) rows from the physical inventory
 * checklist into Supabase `catalog` with course = "FSM".
 *
 * Mapping decisions:
 *   - category: always "Equipment" (the only vocabulary the app offers besides Tools)
 *   - condition: "Good" when every unit is good, "Damaged" when any unit is defective
 *     (catalog has no notes column, so defect remarks are not stored)
 *   - quantity: total unit count ("1 + 2lid" -> 2, "3 and 4" -> 7)
 *   - status: "Available" for all rows (the app only allows Available/Borrowed)
 *   - barcode / asset_tag / image_url: empty (not in the source doc)
 *   - no student notifications (direct insert, not the API create path)
 *
 * Idempotent: a row is skipped when an FSM catalog item already exists with the
 * same item_name + quantity + condition. Note the checklist has three identical
 * "White table cloth" (2, Damaged) lines -- all three insert on the first run,
 * and a re-run then skips every matching row.
 *
 * Usage:
 *   cd backend
 *   node scripts/seed-fsm-catalog.js --dry-run  # report only
 *   node scripts/seed-fsm-catalog.js            # insert
 *
 * Requires env vars (backend/.env): SUPABASE_URL, SUPABASE_SERVICE_KEY
 */

require("dotenv").config();

const { randomUUID } = require("crypto");
const { createClient } = require("@supabase/supabase-js");

const DRY_RUN = process.argv.includes("--dry-run");
const COURSE = "FSM";
const BATCH_SIZE = 50;

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY;
if (!supabaseUrl || !supabaseKey) {
  console.error("FATAL: SUPABASE_URL and SUPABASE_SERVICE_KEY must be set in backend/.env");
  process.exit(1);
}
const supabase = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false } });

/** Source rows: [item_name, quantity, condition] from the 2026 checklist. */
const ITEMS = [
  ["Clear Cup with Design", 17, "Good"],
  ["Small round Cup", 17, "Damaged"],
  ["Round Cup", 3, "Good"],
  ["Cup with Flower", 2, "Good"],
  ["Soup Bowl", 3, "Damaged"],
  ["Soup Cup", 28, "Good"],
  ["Center Vase plain Tall", 9, "Damaged"],
  ["Center Vase with Design", 2, "Damaged"],
  ["Sugar Cup", 2, "Damaged"],
  ["Square Cup", 3, "Good"],
  ["Fork", 35, "Good"],
  ["Spoon", 10, "Good"],
  ["Dinner Plate (Large Size)", 20, "Good"],
  ["Dinner Plate (Medium Size)", 4, "Good"],
  ["Dinner Plate (Small Size)", 13, "Damaged"],
  ["Stainless Steel Chafing Dish", 4, "Good"],
  ["Stainless Steel Sterno", 26, "Damaged"],
  ["Food Canister Container", 10, "Damaged"],
  ["Storage Box", 1, "Good"],
  ["Oval plate", 3, "Good"],
  ["Chinese soup spoon", 9, "Good"],
  ["Ceramic asian soup spoon", 15, "Good"],
  ["Glass Jar", 1, "Good"],
  ["Ceramic round gold side", 5, "Damaged"],
  ["Design plate", 2, "Good"],
  ["10inch round plate", 24, "Good"],
  ["Mortar and pestle", 7, "Good"],
  ["Salad bowl", 1, "Good"],
  ["Small bowl", 9, "Good"],
  ["Black plate", 1, "Good"],
  ["Dessert plate", 16, "Good"],
  ["Pasta plate", 3, "Good"],
  ["Leaf shape", 1, "Good"],
  ["Round Porcelain plate", 63, "Good"],
  ["Green table cloth", 2, "Damaged"],
  ["White table napkin", 4, "Damaged"],
  ["White table cloth", 2, "Damaged"],
  ["Mint green lace tablecloth", 1, "Damaged"],
  ["Turquoise blue lace tablecloth", 3, "Damaged"],
  ["Maroon table napkin", 2, "Good"],
  ["Royal blue tablecloth", 4, "Good"],
  ["Gold satin tablecloth", 1, "Damaged"],
  ["Black tablecloth", 1, "Good"],
  ["Purple tablecloth", 1, "Good"],
  ["Beige cloth", 6, "Damaged"],
  ["White tablecloth", 2, "Damaged"],
  ["Agua green sheer tablecloth", 1, "Damaged"],
  ["light blue table cloth", 2, "Damaged"],
  ["White table cloth", 1, "Damaged"],
  ["White cloth", 2, "Good"],
  ["White table cloth", 2, "Damaged"],
  ["Double-ended cocktail jiggers", 29, "Good"],
  ["Stainless Steel Shot Glasses", 8, "Damaged"],
  ["three-piece Cobbler cocktail shakers", 5, "Good"],
  ["Cocktail shaker strainer lids", 7, "Damaged"],
  ["Irish Coffee Mugs", 24, "Good"],
  ["Corkscrew", 5, "Good"],
  ["Margarita Glasses", 8, "Damaged"],
  ["Martini Glasses", 15, "Good"],
  ["Highball Glasses", 24, "Good"],
  ["Zombie Glasses", 10, "Good"],
  ["White wine glasses", 8, "Good"],
  ["Red wine glasses", 4, "Good"],
  ["Water goblets", 11, "Damaged"],
  ["Brandy shifters", 3, "Good"],
  ["Rock glasses", 2, "Good"],
  ["Poco Grande glasses", 2, "Good"],
  ["Champagne Flutes", 3, "Good"],
  ["Shot glasses", 5, "Good"],
  ["All-purpose Wine Glass", 3, "Good"],
];

async function seed() {
  console.log(`FSM catalog seed${DRY_RUN ? " (dry run)" : ""}`);
  console.log(`Source rows in checklist: ${ITEMS.length}\n`);

  const { data: existing, error: existingError } = await supabase
    .from("catalog")
    .select("item_name, quantity, condition")
    .eq("course", COURSE);
  if (existingError) throw existingError;

  const seen = new Set(
    (existing || []).map((r) => `${r.item_name}|${r.quantity}|${r.condition}`)
  );

  const now = new Date().toISOString();
  const records = [];
  const skipped = [];

  for (const [itemName, quantity, condition] of ITEMS) {
    const key = `${itemName}|${quantity}|${condition}`;
    // Only rows already in the DB are skipped. The checklist itself repeats
    // some lines (e.g. "White table cloth" 2/Damaged appears twice) and those
    // identical source rows must all insert on the first run.
    if (seen.has(key)) {
      skipped.push(itemName);
      continue;
    }
    records.push({
      id: randomUUID(),
      item_name: itemName,
      category: "Equipment",
      course: COURSE,
      quantity,
      available_quantity: quantity,
      available: quantity > 0,
      condition,
      status: "Available",
      image_url: "",
      barcode: "",
      asset_tag: "",
      created_by_admin_id: "",
      created_by_admin_name: "",
      created_at: now,
      updated_at: now,
    });
  }

  console.log("NO.".padEnd(5) + "ITEM".padEnd(40) + "QTY".padEnd(6) + "CONDITION");
  records.forEach((r, i) => {
    console.log(
      String(i + 1).padEnd(5) + r.item_name.padEnd(40) +
      String(r.quantity).padEnd(6) + r.condition
    );
  });

  console.log(
    `\n${records.length} record(s) to insert, ${skipped.length} skipped as already present for course ${COURSE}.`
  );
  if (skipped.length > 0) console.log(`Skipped: ${skipped.join(", ")}`);

  if (DRY_RUN) {
    console.log("\nDry run complete -- nothing written.");
    return;
  }
  if (records.length === 0) {
    console.log("\nNothing new to insert.");
    return;
  }

  for (let i = 0; i < records.length; i += BATCH_SIZE) {
    const batch = records.slice(i, i + BATCH_SIZE);
    const { error: insertError } = await supabase.from("catalog").insert(batch);
    if (insertError) throw insertError;
    console.log(`Inserted batch ${Math.floor(i / BATCH_SIZE) + 1} (${batch.length} rows).`);
  }

  console.log(`\nInserted ${records.length} catalog record(s) into course ${COURSE}.`);
}

seed()
  .then(() => {
    console.log("\nDone.");
    process.exitCode = 0;
  })
  .catch((err) => {
    console.error("\nSeed failed:", err.message);
    process.exitCode = 1;
  });
