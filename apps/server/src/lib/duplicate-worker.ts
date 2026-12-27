import { parentPort, workerData } from "node:worker_threads";
import { candidatesFromRows, findDuplicateGroups, type CandidateRow } from "./duplicate-detection.js";

// One search for duplicates and out: the rows come as the JSON text PostgreSQL wrote, so the
// server's own thread never goes through them.
parentPort!.postMessage(findDuplicateGroups(candidatesFromRows(JSON.parse(workerData as string) as CandidateRow[])));
