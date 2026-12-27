import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import SessionWatcher from "./components/SessionWatcher";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "MediQueue — Token Slip",
  description: "MediQueue token booking and queue tracking",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <Script id="mediqueue-root-back-bootstrap" strategy="beforeInteractive">
        {`(() => {
          const pathname = window.location.pathname.replace(/\\/+$/, '') || '/';
          const isPatientPortal = pathname === '/book';
          const isStaffPortal = pathname === '/reception' || pathname === '/admin';
          if (!isPatientPortal && !isStaffPortal) return;
          if (isPatientPortal && !window.localStorage.getItem('opd-queue-patient-auth')) return;

          const guardUrl = window.location.href;
          const currentState = window.history.state;
          const state = typeof currentState === 'object' && currentState !== null && !Array.isArray(currentState)
            ? currentState
            : {};
          const existingGuardId = state.rootGuardEntryId;
          const canReuseGuard = state.rootGuard === true
            && typeof existingGuardId === 'string'
            && state.rootGuardUrl === guardUrl
            && state.rootGuardBufferVersion === 2;
          const guardId = canReuseGuard
            ? existingGuardId
            : Date.now() + '-' + Math.random().toString(36).slice(2);
          const getGuardState = (entryKind, sourceState) => ({
            ...(typeof sourceState === 'object' && sourceState !== null && !Array.isArray(sourceState)
              ? sourceState
              : {}),
            rootGuard: true,
            rootGuardEntryId: guardId,
            rootGuardUrl: guardUrl,
            rootGuardBufferVersion: 2,
            rootGuardEntryKind: entryKind,
          });

          if (!canReuseGuard) {
            window.history.pushState(getGuardState('buffer', state), '', guardUrl);
            window.history.pushState(getGuardState('active', state), '', guardUrl);
          }

          window.addEventListener('popstate', (event) => {
            const ready = document.documentElement.dataset.rootBackGuardReady;
            if (ready === 'true' || ready === 'inactive') return;
            const poppedState = event.state;
            if (
              isPatientPortal
              && typeof poppedState === 'object'
              && poppedState !== null
              && 'mediQueueView' in poppedState
              && typeof poppedState.mediQueueView === 'string'
            ) return;

            event.stopImmediatePropagation();
            const nextState = getGuardState('active', poppedState);
            window.history.pushState(nextState, '', guardUrl);
            const innerDialog = document.querySelector(
              '[role="dialog"][aria-modal="true"]:not([data-root-back-logout="true"])'
            );
            if (innerDialog) {
              window.dispatchEvent(new Event('mediqueue:back'));
              return;
            }
            document.documentElement.dataset.rootBackGuardPending = 'true';
            window.dispatchEvent(new Event('mediqueue:root-back'));
          }, true);
        })();`}
      </Script>
      <body className="min-h-full flex flex-col">
        {children}
        <SessionWatcher />
      </body>
    </html>
  );
}
