/**
 * File: src/locations/occupancy.ts
 * Purpose: Occupancy rate — the ONE copy (core, pure): occupied rentable units ÷ rentable units (category UNIT,
 *          common areas never count), whole percent, 0 without units. Used by the Buildings list and the dashboard.
 */
export const occupancyRate = (occupiedUnits: number, rentableUnits: number) => (rentableUnits ? Math.round((occupiedUnits / rentableUnits) * 100) : 0);
