import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Outfit } from "next/font/google";
import "./globals.css";
import RegistrarSW from "@/components/RegistrarSW";
import { COLOR_TEMA, DESCRIPCION_SISTEMA, NOMBRE_SISTEMA } from "@/lib/marca";
import { SCRIPT_TEMA } from "@/lib/temas";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Solo para el nombre de la empresa (barra de arriba e inicio de sesión)
const outfit = Outfit({ variable: "--font-outfit", subsets: ["latin"], weight: ["500", "600"] });

export const metadata: Metadata = {
  title: NOMBRE_SISTEMA,
  description: DESCRIPCION_SISTEMA,
  applicationName: NOMBRE_SISTEMA,
  // iPhone / iPad: se abre como app (sin barra del navegador) al agregarlo a la pantalla de inicio
  appleWebApp: { capable: true, title: NOMBRE_SISTEMA, statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: COLOR_TEMA,
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // suppressHydrationWarning: el script del <head> pone los colores del usuario en <html> antes de que cargue React
    <html lang="es-MX" suppressHydrationWarning>
      <head>
        {/* Colores del usuario guardados en el equipo: se aplican antes de pintar para no ver el verde un momento */}
        <script dangerouslySetInnerHTML={{ __html: SCRIPT_TEMA }} />
      </head>
      <body
        className={`${geistSans.variable} ${geistMono.variable} ${outfit.variable} antialiased`}
      >
        {children}
        <RegistrarSW />
      </body>
    </html>
  );
}
