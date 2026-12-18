export interface BrowserLocation {
  latitude: number;
  longitude: number;
  accuracy: number;
}

function getLocationErrorMessage(error: GeolocationPositionError): string {
  if (error.code === error.PERMISSION_DENIED) {
    return 'Allow location access to continue with a clinic QR booking.';
  }
  if (error.code === error.TIMEOUT) {
    return 'Could not get your location in time. Try again near a window or outdoors.';
  }
  return 'Your device could not determine its location. Check location services or try a phone at the clinic.';
}

export function getBrowserLocation(): Promise<BrowserLocation> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Location access is not available in this browser.'));
      return;
    }

    const handleSuccess = ({ coords }: GeolocationPosition) => resolve({
      latitude: coords.latitude,
      longitude: coords.longitude,
      accuracy: coords.accuracy,
    });

    navigator.geolocation.getCurrentPosition(
      handleSuccess,
      (error) => {
        if (error.code === error.PERMISSION_DENIED) {
          reject(new Error(getLocationErrorMessage(error)));
          return;
        }

        navigator.geolocation.getCurrentPosition(
          handleSuccess,
          (fallbackError) => reject(new Error(getLocationErrorMessage(fallbackError))),
          { enableHighAccuracy: false, maximumAge: 0, timeout: 15_000 }
        );
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 }
    );
  });
}
