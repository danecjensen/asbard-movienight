import { movieNight } from "./movie-night.js";

// Every document type registers here. Trip and project types plug in the same way.
export const TYPES = {
  [movieNight.type]: movieNight,
};

export function getType(type) {
  return TYPES[type] || null;
}
