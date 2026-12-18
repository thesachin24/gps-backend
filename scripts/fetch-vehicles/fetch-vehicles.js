
/**
 * AJJAS VEHICLE MASTER DATA EXPORTER
 * ----------------------------------
 * Node.js 18+
 * No external dependencies.
 *
 * Run:
 *   node fetch-vehicles.js
 *
 * Run specific type:
 *   node fetch-vehicles.js 2
 *
 * Force refresh:
 *   node fetch-vehicles.js --force
 *
 * Force refresh specific type:
 *   node fetch-vehicles.js 2 --force
 */

const fs = require("fs/promises");
const path = require("path");

// ==========================================
// CONFIGURATION
// ==========================================

const BASE_URL = "https://crmapi.ajjas.com/vehicle";

const OUTPUT_DIR = path.join(__dirname, "../../src/data/vehicles");

const MAX_RETRIES = 3;
const REQUEST_TIMEOUT = 20000;
const REQUEST_DELAY = 500;

const VEHICLE_TYPES = {
  1: {
    name: "Two Wheeler",
    slug: "two-wheeler"
  },
  2: {
    name: "Four Wheeler",
    slug: "four-wheeler"
  },
  3: {
    name: "Three Wheeler",
    slug: "three-wheeler"
  },
  4: {
    name: "Heavy Vehicle",
    slug: "heavy-vehicle"
  }
};

// ==========================================
// UTILITIES
// ==========================================

const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJSON(filePath) {
  return JSON.parse(
    await fs.readFile(filePath, "utf8")
  );
}

async function saveJSON(filePath, data) {
  await fs.mkdir(path.dirname(filePath), {
    recursive: true
  });

  const tempPath = `${filePath}.tmp`;

  await fs.writeFile(
    tempPath,
    JSON.stringify(data, null, 2),
    "utf8"
  );

  await fs.rename(tempPath, filePath);
}

function log(message) {
  console.log(`[${new Date().toLocaleTimeString()}] ${message}`);
}

// ==========================================
// API REQUEST WITH RETRY
// ==========================================

async function fetchAPI(url) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const controller = new AbortController();

    const timeout = setTimeout(
      () => controller.abort(),
      REQUEST_TIMEOUT
    );

    try {
      const response = await fetch(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "Vehicle-Master-Exporter/1.0"
        },
        signal: controller.signal
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const result = await response.json();

      if (
        result.message !== "OK" ||
        !Array.isArray(result.data)
      ) {
        throw new Error("Invalid API response");
      }

      return result.data;

    } catch (error) {
      log(
        `API attempt ${attempt}/${MAX_RETRIES} failed: ${error.message}`
      );

      if (attempt === MAX_RETRIES) {
        throw error;
      }

      await sleep(attempt * 2000);

    } finally {
      clearTimeout(timeout);
    }
  }
}

// ==========================================
// FETCH VEHICLE MAKES
// ==========================================

async function fetchMakes(type) {
  const url = `${BASE_URL}/makes?typ=${type}`;

  log(`Fetching makes: ${url}`);

  const data = await fetchAPI(url);

  return data.map((item) => ({
    id: item.idx,
    name: item.nm
  }));
}

// ==========================================
// FETCH VEHICLE MODELS
// ==========================================

async function fetchModels(type, makeId) {
  const url = `${BASE_URL}/model?typ=${type}&mid=${makeId}`;

  const data = await fetchAPI(url);

  return data.map((item) => ({
    id: item.idx,
    name: item.nm,
    mileage: item.mlg ?? null
  }));
}

// ==========================================
// EXPORT ONE VEHICLE TYPE
// ==========================================

async function exportVehicleType(type, force = false) {
  const vehicle = VEHICLE_TYPES[type];

  if (!vehicle) {
    throw new Error(`Invalid vehicle type: ${type}`);
  }

  const baseDir = path.join(
    OUTPUT_DIR,
    vehicle.slug
  );

  const makesDir = path.join(baseDir, "makes");
  const modelsDir = path.join(baseDir, "models");

  const makesFile = path.join(baseDir, "makes.json");
  const summaryFile = path.join(baseDir, "summary.json");

  await fs.mkdir(modelsDir, { recursive: true });

  log(`========================================`);
  log(`STARTING: ${vehicle.name}`);
  log(`========================================`);

  // ----------------------------------------
  // 1. FETCH MAKES
  // ----------------------------------------

  let makes;

  if (!force && await fileExists(makesFile)) {
    log("Using existing makes.json");

    const saved = await readJSON(makesFile);
    makes = saved.makes;

  } else {
    makes = await fetchMakes(type);

    await saveJSON(makesFile, {
      type,
      vehicle: vehicle.name,
      totalMakes: makes.length,
      generatedAt: new Date().toISOString(),
      makes
    });

    log(`Saved ${makes.length} makes`);
  }

  // ----------------------------------------
  // 2. FETCH MODELS MAKE BY MAKE
  // ----------------------------------------

  let downloaded = 0;
  let skipped = 0;
  let failed = 0;
  let totalModels = 0;

  const errors = [];

  for (const make of makes) {
    const modelFile = path.join(
      modelsDir,
      `${make.id}.json`
    );

    if (!force && await fileExists(modelFile)) {
      log(`SKIPPED: ${make.name} (${make.id})`);

      const existing = await readJSON(modelFile);

      if (existing.status === "complete") {
        skipped++;
        totalModels += existing.totalModels || 0;
        continue;
      }

      log(`Previous file incomplete. Retrying ${make.name}`);
    }

    try {
      log(`FETCHING MODELS: ${make.name} (${make.id})`);

      const models = await fetchModels(type, make.id);

      await saveJSON(modelFile, {
        type,
        vehicle: vehicle.name,

        make: {
          id: make.id,
          name: make.name
        },

        status: "complete",
        totalModels: models.length,

        generatedAt: new Date().toISOString(),

        models
      });

      downloaded++;
      totalModels += models.length;

      log(`SAVED: ${make.name} - ${models.length} models`);

    } catch (error) {
      failed++;

      errors.push({
        makeId: make.id,
        makeName: make.name,
        error: error.message
      });

      // Save error separately so failed makes can be retried.
      await saveJSON(modelFile, {
        type,
        vehicle: vehicle.name,
        make: {
          id: make.id,
          name: make.name
        },
        status: "failed",
        error: error.message,
        models: []
      });

      log(`FAILED: ${make.name}: ${error.message}`);
    }

    await sleep(REQUEST_DELAY);
  }

  // ----------------------------------------
  // 3. SAVE CATEGORY SUMMARY
  // ----------------------------------------

  const summary = {
    type,
    vehicle: vehicle.name,

    totalMakes: makes.length,
    downloaded,
    skipped,
    failed,
    totalModels,

    status: failed === 0 ? "complete" : "partial",

    errors,

    generatedAt: new Date().toISOString()
  };

  await saveJSON(summaryFile, summary);

  log(`COMPLETED: ${vehicle.name}`);
  log(JSON.stringify(summary, null, 2));

  return summary;
}

// ==========================================
// MAIN EXPORT
// ==========================================

async function main() {
  const args = process.argv.slice(2);

  const force = args.includes("--force");

  const selectedType = args.find((arg) =>
    Object.prototype.hasOwnProperty.call(
      VEHICLE_TYPES,
      arg
    )
  );

  const types = selectedType
    ? [Number(selectedType)]
    : [1, 2, 3, 4];

  await fs.mkdir(OUTPUT_DIR, {
    recursive: true
  });

  log("AJJAS VEHICLE DATA EXPORT STARTED");

  const results = [];

  for (const type of types) {
    try {
      const result = await exportVehicleType(
        type,
        force
      );

      results.push(result);

    } catch (error) {
      log(`TYPE ${type} FAILED: ${error.message}`);

      results.push({
        type,
        status: "failed",
        error: error.message
      });
    }
  }

  // ----------------------------------------
  // 4. MASTER METADATA
  // ----------------------------------------

  const metadata = {
    schemaVersion: "1.0.0",

    source: "Ajjas CRM API",

    generatedAt: new Date().toISOString(),

    summary: {
      totalVehicleTypes: types.length,

      completed: results.filter(
        item => item.status === "complete"
      ).length,

      partial: results.filter(
        item => item.status === "partial"
      ).length,

      failed: results.filter(
        item => item.status === "failed"
      ).length,

      totalMakes: results.reduce(
        (sum, item) => sum + (item.totalMakes || 0),
        0
      ),

      totalModels: results.reduce(
        (sum, item) => sum + (item.totalModels || 0),
        0
      )
    },

    vehicleTypes: results
  };

  await saveJSON(
    path.join(OUTPUT_DIR, "metadata.json"),
    metadata
  );

  log("========================================");
  log("EXPORT FINISHED");
  log(JSON.stringify(metadata.summary, null, 2));
  log("========================================");

  if (metadata.summary.failed > 0 ||
      metadata.summary.partial > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("FATAL ERROR:", error);
  process.exitCode = 1;
});
