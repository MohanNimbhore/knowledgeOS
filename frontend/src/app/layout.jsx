import "./globals.css";

export const metadata = {
  title: "KnowledgeOS",
  description: "Enterprise AI Knowledge Management Platform",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className="dark bg-background text-foreground antialiased">
      <body>{children}</body>
    </html>
  );
}
