export interface BrowserLocation {
  latitude: number;
  longitude: number;
  accuracy: number;
}

function getLocationErrorMessage(error: GeolocationPositionError): string {
  if (error.code === error.PERMISSION_DENIED) {
    return 'Location permission was denied. Allow location access and try again.';
  }
  if (error.code === error.POSITION_UNAVAILABLE) {
    return 'Your location is unavailable right now. Check your device location services and try again.';
  }
  if (error.code === error.TIMEOUT) {
    return 'Location detection timed out. Please try again.';
  }
  return 'Could not detect your location. Check location services and try again.';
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

    const requestPosition = (options: PositionOptions, canRetry: boolean) => {
      try {
        navigator.geolocation.getCurrentPosition(
          handleSuccess,
          (error) => {
            if (
              canRetry
              && (error.code === error.POSITION_UNAVAILABLE || error.code === error.TIMEOUT)
            ) {
              requestPosition(
                { enableHighAccuracy: false, timeout: 15_000, maximumAge: 600_000 },
                false
              );
              return;
            }
            reject(new Error(getLocationErrorMessage(error)));
          },
          options
        );
      } catch (error) {
        reject(error instanceof Error ? error : new Error('Could not detect your location.'));
      }
    };

    requestPosition({ enableHighAccuracy: true, timeout: 10_000 }, true);
  });
}
