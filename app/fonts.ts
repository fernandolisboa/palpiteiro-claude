import { Geist, Geist_Mono } from "next/font/google";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

/** Classes do <body>. Também no `global-error`, que troca a root layout inteira. */
export const BODY_CLASS = `${geistSans.variable} ${geistMono.variable} antialiased`;
