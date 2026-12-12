export const MAX_GEOFENCE_ACCURACY_METERS = 100;
export const CLINIC_GEOFENCE_RADIUS_METERS = 200;

export function isWithinClinicGeofence(
  latitude: number,
  longitude: number,
  accuracy: number,
  clinicLatitude: number,
  clinicLongitude: number
): boolean {
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const earthRadiusMeters = 6_371_000;
  const latitudeDifference = toRadians(clinicLatitude - latitude);
  const longitudeDifference = toRadians(clinicLongitude - longitude);
  const haversine = Math.sin(latitudeDifference / 2) ** 2
    + Math.cos(toRadians(latitude))
    * Math.cos(toRadians(clinicLatitude))
    * Math.sin(longitudeDifference / 2) ** 2;
  const distanceMeters = 2 * earthRadiusMeters * Math.asin(Math.sqrt(Math.min(1, haversine)));

  return distanceMeters + accuracy <= CLINIC_GEOFENCE_RADIUS_METERS;
}
