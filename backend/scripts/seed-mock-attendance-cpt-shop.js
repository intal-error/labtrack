#!/usr/bin/env node
/**
 * MOCK / TEST ATTENDANCE SEED - CpT Shop, November 24, 2026
 *
 * Generates clearly-labeled test attendance rows for the LabTrack logbook so the
 * CpT Shop room history has realistic sample data. These are NOT real sessions.
 *
 * Roster: every active BIT 2nd Year student in Firestore (read-only; student
 * accounts are never modified). Room: lab_rooms row with room_code "cpt-shop".
 *
 * Schedule (Asia/Manila, explicit +08:00 offsets):
 *   time_in  - first student 10:00 AM, each succeeding student +1 minute
 *   time_out - first student 10:20 AM, each succeeding student +1 minute
 *   (same student order for both)
 *
 * Writes ONLY to Supabase `lab_attendance` (what the Attendance Logbook reads).
 * Firestore's labAttendance collection is legacy and untouched.
 *
 * Idempotent: students that already have a row for this date + room are skipped,
 * so re-running inserts nothing new.
 *
 * Usage:
 *   cd backend
 *   node scripts/seed-mock-attendance-cpt-shop.js --dry-run  # report only
 *   node scripts/seed-mock-attendance-cpt-shop.js            # insert
 *
 * Requires env vars (backend/.env): FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL,
 *   FIREBASE_PRIVATE_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY
 */

require("dotenv").config();

const admin = require("firebase-admin");
const { randomUUID } = require("crypto");
const { createClient } = require("@supabase/supabase-js");

const DRY_RUN = process.argv.includes("--dry-run");

const DATE = "2026-11-24";
const SUBJECT = "LAB";
const PROFESSOR = "Joriel Flynn V. Mazo";
const ROOM_CODE = "cpt-shop";
const TZ_OFFSET = "+08:00"; // Asia/Manila, no DST
const FIRST_IN_MINUTES = 10 * 60; // 10:00 AM
const FIRST_OUT_MINUTES = 10 * 60 + 20; // 10:20 AM
const USERS = "users";

/** "2026-11-24" + minutes-after-midnight + offset -> ISO instant. */
function isoAt(minutesAfterMidnight) {
  const h = Math.floor(minutesAfterMidnight / 60);
  const m = minutesAfterMidnight % 60;
  return `${DATE}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00${TZ_OFFSET}`;
}

// --- Firebase Admin Init (read-only: Firestore student profiles) ---
const projectId = process.env.FIREBASE_PROJECT_ID;
const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY;

if (!projectId || !clientEmail || !rawPrivateKey) {
  console.error("Missing Firebase credentials in environment variables.");
  process.exit(1);
}

const privateKey = rawPrivateKey
  .replace(/\\n/g, "\n")
  .replace(/\r\n/g, "\n")
  .replace(/\r/g, "\n");

admin.initializeApp({
  credential: admin.credential.cert({ projectId, clientEmail, privateKey }),
});

const db = admin.firestore();

// --- Supabase Init (attendance writes) ---
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error("Missing Supabase credentials in environment variables.");
  console.error(`SUPABASE_URL: ${supabaseUrl ? "OK" : "MISSING"}`);
  console.error(`SUPABASE_SERVICE_KEY: ${supabaseKey ? "OK" : "MISSING"}`);
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { persistSession: false },
});

async function loadRoster() {
  const snap = await db.collection(USERS).where("role", "==", "student").get();
  const roster = [];
  for (const doc of snap.docs) {
    const data = doc.data();
    if ((data.course || "").trim() !== "BIT") continue;
    if ((data.year || "").trim() !== "2nd Year") continue;
    if ((data.status || "active") !== "active") continue;
    const schoolId = (data.schoolId || data.schoolID || "").trim();
    if (!schoolId) continue;
    roster.push({
      userId: doc.id,
      schoolId,
      firstName: (data.firstName || "").trim(),
      lastName: (data.lastName || "").trim(),
      course: (data.course || "").trim(),
      year: (data.year || "").trim(),
      section: (data.section || "").trim(),
    });
  }
  // Deterministic order so sign-in/time-out sequences are reproducible.
  roster.sort((a, b) => a.schoolId.localeCompare(b.schoolId));
  return roster;
}

async function seed() {
  console.log(`MOCK attendance seed${DRY_RUN ? " (DRY RUN -- no writes)" : ""}`);
  console.log(`Date: ${DATE} | Room: ${ROOM_CODE} | Subject: ${SUBJECT} | Professor: ${PROFESSOR}\n`);

  const { data: room, error: roomError } = await supabase
    .from("lab_rooms")
    .select("id, room_name, room_code")
    .eq("room_code", ROOM_CODE)
    .single();
  if (roomError || !room) {
    throw new Error(`lab_rooms row for room_code "${ROOM_CODE}" not found: ${roomError?.message || ""}`);
  }
  console.log(`Room: ${room.room_name} (${room.room_code})\n`);

  const roster = await loadRoster();
  console.log(`Roster: ${roster.length} active BIT 2nd Year student(s) from Firestore.\n`);
  if (roster.length === 0) {
    console.log("Nothing to seed.");
    return;
  }

  // Duplicate guard: skip students that already have a row for this date + room.
  const { data: existing, error: existingError } = await supabase
    .from("lab_attendance")
    .select("student_school_id")
    .eq("date", DATE)
    .eq("room_code", ROOM_CODE);
  if (existingError) throw existingError;
  const alreadySeeded = new Set((existing || []).map((r) => r.student_school_id));

  const nowIso = new Date().toISOString();
  const records = [];
  const skipped = [];

  roster.forEach((student, index) => {
    if (alreadySeeded.has(student.schoolId)) {
      skipped.push(student.schoolId);
      return;
    }
    const timeIn = isoAt(FIRST_IN_MINUTES + index);
    const timeOut = isoAt(FIRST_OUT_MINUTES + index);
    records.push({
      id: randomUUID(),
      student_school_id: student.schoolId,
      user_id: student.userId,
      first_name: student.firstName,
      last_name: student.lastName,
      school_id: student.schoolId,
      course: student.course,
      year: student.year,
      section: student.section,
      subject: SUBJECT,
      professor: PROFESSOR,
      lab_room: room.room_name,
      room_code: room.room_code,
      date: DATE,
      time_in: timeIn,
      time_out: timeOut,
      total_duration: 20,
      status: "timed_out",
      created_at: timeIn,
      updated_at: timeOut || nowIso,
    });
  });

  console.log(
    `${records.length} record(s) to insert, ${skipped.length} skipped as already present for ${DATE} / ${ROOM_CODE}.`
  );
  if (skipped.length > 0) console.log(`Skipped: ${skipped.join(", ")}\n`);

  console.log("STUDENT".padEnd(28) + "ID".padEnd(14) + "TIME IN".padEnd(12) + "TIME OUT");
  for (const r of records) {
    const name = `${r.first_name} ${r.last_name}`.trim();
    const fmt = (iso) => {
      const d = new Date(iso);
      return d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Manila" });
    };
    console.log(name.padEnd(28) + r.student_school_id.padEnd(14) + fmt(r.time_in).padEnd(12) + fmt(r.time_out));
  }

  if (DRY_RUN) {
    console.log("\nDry run complete -- nothing written.");
    return;
  }
  if (records.length === 0) {
    console.log("\nNothing new to insert.");
    return;
  }

  // Insert in one batch; lab_attendance has no bulk constraint beyond the PK.
  const { error: insertError } = await supabase.from("lab_attendance").insert(records);
  if (insertError) throw insertError;

  console.log(`\nInserted ${records.length} MOCK attendance record(s) into lab_attendance.`);
}

seed()
  .then(async () => {
    console.log("\nDone.");
    process.exitCode = 0;
    await admin.app().delete();
  })
  .catch(async (err) => {
    console.error("\nSeed failed:", err.message);
    process.exitCode = 1;
    await admin.app().delete();
  });
