// Run from web/ with Node 24. No services or credentials required.
import { selectRecommendation } from "../src/lib/watch-recommendations.ts";
import { scenarios } from "./watch-recommendations.fixtures.mts";

const results = Object.entries(scenarios).map(([scenario, { input, examples }]) => ({
  scenario, week: input.week, ...selectRecommendation(input, examples, { allowFictional: true }),
}));
console.log(JSON.stringify({ fictional: true, results }, null, 2));
