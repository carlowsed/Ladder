import datasetCsv from "../../notebooks/ladder_tasks_dataset.csv?raw";
import { parseImportedTasks } from "./settingsData.js";

export const notebookSeedTasks = parseImportedTasks(
  datasetCsv,
  "ladder_tasks_dataset.csv"
);
