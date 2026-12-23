import type { City } from './schemas.js';

export const CITY_DEFAULT_COORDS: Record<City, { lat: number; lng: number; address: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, address: 'MG Road, Bengaluru' },
  Mumbai: { lat: 19.076, lng: 72.8777, address: 'Bandra West, Mumbai' },
  Delhi: { lat: 28.6139, lng: 77.209, address: 'Connaught Place, Delhi' },
  Hyderabad: { lat: 17.385, lng: 78.4867, address: 'Banjara Hills, Hyderabad' },
  Chennai: { lat: 13.0827, lng: 80.2707, address: 'T. Nagar, Chennai' },
  Pune: { lat: 18.5204, lng: 73.8567, address: 'Koregaon Park, Pune' },
};

const EARTH_RADIUS_KM = 6371;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export interface EtaInput {
  maxPrepMinutes: number;
  restaurantLat: number;
  restaurantLng: number;
  deliveryLat: number;
  deliveryLng: number;
}

export interface EtaResult {
  prep_minutes: number;
  travel_minutes: number;
  eta_minutes: number;
  distance_km: number;
}

/**
 * Deterministic delivery ETA: max dish prep_minutes + travel time (~22 km/h urban speed + 5 min handoff).
 */
export function computeDeliveryEtaMinutes(input: EtaInput): EtaResult {
  const distanceKm = haversineKm(
    input.restaurantLat,
    input.restaurantLng,
    input.deliveryLat,
    input.deliveryLng,
  );
  const travelMinutes = Math.max(5, Math.round((distanceKm / 22) * 60) + 5);
  const prepMinutes = Math.max(1, Math.round(input.maxPrepMinutes));
  return {
    prep_minutes: prepMinutes,
    travel_minutes: travelMinutes,
    eta_minutes: prepMinutes + travelMinutes,
    distance_km: Math.round(distanceKm * 100) / 100,
  };
}
