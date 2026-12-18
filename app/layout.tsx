import { Manrope } from "next/font/google";
import localFont from "next/font/local";
import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";
import "@mantine/dates/styles.css";
import "@sovereignsquad/gds-theme/styles.css";
import "driver.js/dist/driver.css";
import "./globals.css";
import { PwaSetup } from "./components/PwaSetup";
import { Providers } from "./components/Providers";
import { AppLayout } from "./components/AppLayout";
import { BackToTopButton } from "./components/BackToTopButton";
import { APP_CHROME_COLORS } from "@/lib/theme/app-chrome-colors";

const manrope = Manrope({
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-manrope",
  display: "swap",
});

const funnel = localFont({
  src: "./fonts/FunnelDisplay.ttf",
  weight: "300 800",
  variable: "--font-funnel",
  display: "swap",
});

export const metadata = {
  title: {
    template: "%s · Sales Lead Generator",
    default: "Sales Lead Generator",
  },
  description: "Find sponsors and partners. Close them faster.",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Sales Leads",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${manrope.variable} ${funnel.variable}`}
      data-gds-theme-preset="default"
      data-mantine-color-scheme="light"
    >
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
        <meta name="theme-color" content={APP_CHROME_COLORS.themeColor} />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="mobile-web-app-capable" content="yes" />
        <link rel="manifest" href="/manifest.json" />
        <link rel="icon" href="/logo.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" href="/icon-192.png" />
      </head>
      <body>
        <Providers>
          <PwaSetup />
          <BackToTopButton />
          <AppLayout>
            {children}
          </AppLayout>
        </Providers>
      </body>
    </html>
  );
}
