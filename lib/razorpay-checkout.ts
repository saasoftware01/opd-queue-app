export interface RazorpayOrderResponse {
  mode: 'payment';
  order_id: string;
  amount: number;
  currency: string;
  key_id: string;
  clinic_name: string;
}

export interface RazorpayPaymentResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

export interface RazorpayCheckoutOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill: { name: string; contact: string; email?: string };
  handler: (response: RazorpayPaymentResponse) => void;
  modal: { ondismiss: () => void };
}

export interface RazorpayCheckoutInstance {
  open: () => void;
  on: (event: 'payment.failed', handler: (response: { error?: { description?: string } }) => void) => void;
}

export type RazorpayCheckoutConstructor = new (options: RazorpayCheckoutOptions) => RazorpayCheckoutInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayCheckoutConstructor;
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isRazorpayOrderResponse(value: unknown): value is RazorpayOrderResponse {
  if (!isObjectRecord(value)) return false;
  return value.mode === 'payment'
    && typeof value.order_id === 'string'
    && typeof value.amount === 'number'
    && typeof value.currency === 'string'
    && typeof value.key_id === 'string'
    && typeof value.clinic_name === 'string';
}

export function loadRazorpayCheckout(): Promise<RazorpayCheckoutConstructor> {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);

  return new Promise((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>('script[data-razorpay-checkout]');
    const shouldAppend = !script;
    if (!script) {
      script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.dataset.razorpayCheckout = 'true';
    }

    script.addEventListener('load', () => {
      if (window.Razorpay) resolve(window.Razorpay);
      else reject(new Error('Razorpay Checkout could not be initialized.'));
    }, { once: true });
    script.addEventListener('error', () => reject(new Error('Unable to load Razorpay Checkout.')), { once: true });
    if (shouldAppend) document.body.appendChild(script);
  });
}
