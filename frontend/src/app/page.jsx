"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import api from "@/lib/api";

export default function HomePage() {
  const [orgSlug, setOrgSlug] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    const loadOrganization = async () => {
      const response = await api.get("/organizations").catch(() => null);
      const organizations = response?.data?.data || [];
      if (mounted && organizations.length === 1) {
        setOrgSlug(organizations[0].slug);
      }
      // When there are zero or multiple organizations, stay on the landing
      // page and let the user explicitly select via /org-select.
      if (mounted) {
        setLoading(false);
      }
    };
    loadOrganization();
    return () => {
      mounted = false;
    };
  }, []);

  const documentsHref = orgSlug ? `/org/${orgSlug}/documents` : "/org-select";
  const chatHref = orgSlug ? `/org/${orgSlug}/chat` : "/org-select";

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <div className="text-center">
          <p className="text-muted-foreground">Loading organizations...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-4">
      <div className="max-w-2xl text-center">
        <h1 className="text-4xl font-bold tracking-tight text-foreground mb-4">
          KnowledgeOS
        </h1>
        <p className="text-lg text-muted-foreground mb-8">
          Enterprise AI knowledge base with source-grounded answers.
        </p>
        <div className="flex flex-col sm:flex-row gap-4 justify-center">
          <Link
            href={documentsHref}
            className="inline-flex items-center justify-center rounded-md bg-primary px-6 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50"
          >
            Documents
          </Link>
          <Link
            href={chatHref}
            className="inline-flex items-center justify-center rounded-md bg-secondary px-6 py-2 text-sm font-medium text-secondary-foreground transition-colors hover:bg-secondary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50"
          >
            AI Assistant
          </Link>
        </div>
      </div>
    </div>
  );
}
