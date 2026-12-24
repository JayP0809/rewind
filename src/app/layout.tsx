import type { Metadata } from "next";
import {
  Geist,
  Geist_Mono,
} from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const THEME_BEFORE_PAINT = `(function(){try{var e=document.querySelector("[data-landing]");if(!e)return;var t=localStorage.getItem("rewind-study-theme");if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";e.setAttribute("data-theme",t)}catch(_){}})()`;

export const metadata: Metadata = {
  title: "Rewind",
  description: "Rewind is the undo button for warehouse stock records.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {children}
        {/* The landing page is drawn on the server, which cannot know the visitor's theme. This line sets it
            from the same two sources as the theme switch (saved choice, then system setting) before the
            first paint. It lives here because a script rendered inside a page makes React report an error
            when that page is entered by client navigation. Elsewhere it finds nothing and does nothing. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BEFORE_PAINT }} />
      </body>
    </html>
  );
}
