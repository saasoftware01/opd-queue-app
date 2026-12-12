export interface BrowserLocation {
  latitude: number;
  longitude: number;
  accuracy: number;
}

export function getBrowserLocation(): Promise<BrowserLocation> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Location access is not available in this browser.'));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy,
      }),
      (error) => reject(new Error(
        error.code === error.PERMISSION_DENIED
          ? 'Allow location access to continue with a clinic QR booking.'
          : error.code === error.TIMEOUT
            ? 'Could not get your location in time. Try again or book online.'
            : 'Your location is unavailable. Try again or book online.'
      )),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 }
    );
  });
}
