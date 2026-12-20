"use client";

/**
 * Dashboard page - KnowledgeOS.
 * Protected route - requires authentication.
 * Follows the approved dark enterprise SaaS design system.
 */

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { me, refresh } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

export default function DashboardPage() {
  const [profile, setProfile] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  const loadProfile = async () => {
    try {
      // Restore access token from HttpOnly refresh cookie if not in memory
      if (typeof window !== "undefined" && !window.knowledgeosToken) {
        await refresh();
      }
      const data = await me();
      setProfile(data.data);
    } catch (err) {
      setError(err.response?.data?.error?.message || "Failed to load profile");
      if (err.response?.status === 401) {
        router.push("/login");
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProfile();
  }, [router]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-muted-foreground">Loading dashboard...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md">
          <CardContent className="text-center py-10">
            <p className="text-destructive">{error}</p>
            <Button onClick={() => router.push("/login")} className="mt-4">
              Sign in
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const org = profile?.organization;

  return (
    <div className="min-h-screen bg-background p-4">
      <div className="max-w-4xl mx-auto">
        <div className="flex justify-between items-center mb-8">
          <div>
            <h1 className="text-3xl font-bold text-foreground">Dashboard</h1>
            <p className="text-muted-foreground">
              Welcome back, {profile?.user?.email}
            </p>
          </div>
          <Button onClick={() => router.push("/org-select")} variant="outline">
            Change organization
          </Button>
        </div>

        <Card className="mb-8">
          <CardHeader>
            <CardTitle className="text-xl">Current Organization</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {org ? (
              <div className="flex items-center gap-4">
                <div className="h-12 w-12 rounded-lg bg-primary/10 flex items-center justify-center text-primary font-semibold">
                  {org.name.charAt(0).toUpperCase()}
                </div>
                <div>
                  <h3 className="font-semibold text-foreground">{org.name}</h3>
                  <Badge variant="secondary">{org.role}</Badge>
                </div>
              </div>
            ) : (
              <div className="text-center py-8">
                <p className="text-muted-foreground">
                  No active organization. Select one to continue.
                </p>
                <Button onClick={() => router.push("/org-select")}>
                  Select organization
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-xl">Quick actions</CardTitle>
            <CardDescription>Get started with your knowledge base</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card className="p-6">
              <h4 className="font-semibold text-foreground mb-2">Upload document</h4>
              <p className="text-sm text-muted-foreground mb-4">
                Add knowledge files to your organization
              </p>
              <Button variant="outline" className="w-full" onClick={() => org && router.push(`/org/${org.slug}/documents`)}>
                Upload
              </Button>
            </Card>
            <Card className="p-6">
              <h4 className="font-semibold text-foreground mb-2">Ask AI assistant</h4>
              <p className="text-sm text-muted-foreground mb-4">
                Query your knowledge base with citations
              </p>
              <Button variant="outline" className="w-full" onClick={() => org && router.push(`/org/${org.slug}/chat`)}>
                Start chat
              </Button>
            </Card>
            <Card className="p-6">
              <h4 className="font-semibold text-foreground mb-2">Manage members</h4>
              <p className="text-sm text-muted-foreground mb-4">
                Invite team members to your org
              </p>
              <Button variant="outline" className="w-full" onClick={() => router.push("/org-select")} disabled={!org}>
                Manage
              </Button>
            </Card>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
