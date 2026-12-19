"use client";

/**
 * Organization selection page - KnowledgeOS.
 * Follows the approved dark enterprise SaaS design system.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { me } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";

export default function OrgSelectPage() {
  const [organizations, setOrganizations] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  const loadOrganizations = async () => {
    try {
      const data = await me();
      const org = data.data.organization;
      setOrganizations(org ? [org] : []);
    } catch (err) {
      setError(err.response?.data?.error?.message || "Failed to load organizations");
    } finally {
      setLoading(false);
    }
  };

  const handleSelect = (org) => {
    router.push(`/org/${org.slug}/dashboard`);
  };

  const handleCreate = () => {
    router.push("/org-create");
  };

  // Load on mount
  if (typeof window !== "undefined") {
    loadOrganizations();
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-muted-foreground">Loading organizations...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-background p-4">
      <Card className="w-full max-w-2xl mx-auto">
        <CardHeader>
          <CardTitle className="text-2xl">Select organization</CardTitle>
          <p className="text-muted-foreground">Choose an organization to continue</p>
        </CardHeader>
        <CardContent>
          {error && (
            <div className="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm border border-destructive/20">
              {error}
            </div>
          )}
          {organizations.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-muted-foreground">No organizations found.</p>
              <Button onClick={handleCreate} className="mt-4">
                Create organization
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              {organizations.map((org) => (
                <Button
                  key={org.id}
                  onClick={() => handleSelect(org)}
                  variant="secondary"
                  className="w-full justify-between"
                >
                  <span className="font-medium">{org.name}</span>
                  <span className="text-xs">{org.slug}</span>
                </Button>
              ))}
            </div>
          )}
        </CardContent>
        <CardFooter className="flex flex-col space-y-2 text-center">
          <p className="text-xs text-muted-foreground">
            Need a new organization?
          </p>
          <Button variant="outline" onClick={handleCreate}>
            Create organization
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
