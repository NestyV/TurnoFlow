import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "TurnoFlow",
  description: "Reservas para tu negocio",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es">
      <body className="bg-white text-zinc-900 antialiased">{children}</body>
    </html>
  );
}
