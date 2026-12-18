"use client";

/**
 * Document library page - KnowledgeOS.
 * Protected route - requires authentication and organization context.
 * Follows the approved dark enterprise SaaS design system.
 */

import { useState, useEffect, useCallback } from "react";
import { useRouter, usePathname } from "next/navigation";
import { me } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import UploadDropzone from "@/components/ui/upload-dropzone";
import DocumentCard from "@/components/ui/document-card";
import api from "@/lib/api";

/**
 * DocumentLibraryPage component.
 */
export default function DocumentLibraryPage() {
  const router = useRouter();
  const pathname = usePathname();

  // Extract org slug from pathname: /org/[slug]/documents
  const pathParts = pathname.split("/");
  const orgSlug = pathParts[2];

  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [hasMore, setHasMore] = useState(true);
  const [cursor, setCursor] = useState(null);

  const STATUS_OPTIONS = [
    { value: "all", label: "All" },
    { value: "uploading", label: "Uploading" },
    { value: "processing", label: "Processing" },
    { value: "indexed", label: "Indexed" },
    { value: "error", label: "Error" },
  ];

  const CATEGORY_OPTIONS = [
    { value: "all", label: "All Categories" },
    { value: "hr", label: "HR" },
    { value: "finance", label: "Finance" },
    { value: "engineering", label: "Engineering" },
    { value: "security", label: "Security" },
    { value: "product", label: "Product" },
    { value: "marketing", label: "Marketing" },
    { value: "it", label: "IT" },
    { value: "support", label: "Support" },
    { value: "general", label: "General" },
  ];

  const loadDocuments = useCallback(async (reset = false) => {
    try {
      setLoading(true);
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (categoryFilter !== "all") params.set("category", categoryFilter);
      params.set("limit", "20");
      if (cursor) params.set("cursor", cursor);

      const response = await api.get(`/documents?${params.toString()}`);
      const { data, meta } = response.data;

      if (reset) {
        setDocuments(data);
        setCursor(meta.pagination.cursor);
        setHasMore(meta.pagination.hasMore);
      } else {
        setDocuments((prev) => [...prev, ...data]);
        setCursor(meta.pagination.cursor);
        setHasMore(meta.pagination.hasMore);
      }
    } catch (err) {
      setError(err.response?.data?.error?.message || "Failed to load documents");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, categoryFilter, cursor]);

  const handleDelete = async (docId) => {
    if (!window.confirm("Are you sure you want to delete this document?")) return;
    try {
      await api.delete(`/documents/${docId}`);
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
    } catch (err) {
      setError(err.response?.data?.error?.message || "Failed to delete document");
    }
  };

  const handleDownload = async (docId) => {
    try {
      const response = await api.get(`/documents/${docId}/download-url`);
      const { downloadUrl, fileName } = response.data.data;
      window.open(downloadUrl, "_blank");
    } catch (err) {
      setError(err.response?.data?.error?.message || "Failed to get download URL");
    }
  };

  useEffect(() => {
    loadDocuments(true);
  }, [orgSlug, statusFilter, categoryFilter, loadDocuments]);

  const handleUploadComplete = (document) => {
    setDocuments((prev) => [document, ...prev]);
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <div className="flex flex-col items-center gap-4">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-muted-foreground">Loading documents...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background p-4">
      <div className="max-w-5xl mx-auto">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="text-3xl font-bold text-foreground">Document Library</h1>
            <p className="text-muted-foreground">
              Manage your organization's knowledge base
            </p>
          </div>
          <div className="flex gap-2">
            <Button onClick={() => router.push(`/org/${orgSlug}/chat`)}>
              AI Assistant
            </Button>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm border border-destructive/20">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-3">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm font-semibold">Upload</CardTitle>
              </CardHeader>
              <CardContent>
                <UploadDropzone
                  organizationId={orgSlug}
                  onUploadComplete={handleUploadComplete}
                />
              </CardContent>
            </Card>

            <Card className="mt-4">
              <CardHeader>
                <CardTitle className="text-sm font-semibold">Filters</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-2">
                  <label className="text-xs font-medium text-muted-foreground">Status</label>
                  <div className="space-y-1">
                    {STATUS_OPTIONS.map((opt) => (
                      <Button
                        key={opt.value}
                        onClick={() => setStatusFilter(opt.value)}
                        variant={statusFilter === opt.value ? "default" : "outline"}
                        className="w-full text-sm justify-start"
                      >
                        {opt.label}
                      </Button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-medium text-muted-foreground">Category</label>
                  <div className="space-y-1">
                    {CATEGORY_OPTIONS.map((opt) => (
                      <Button
                        key={opt.value}
                        onClick={() => setCategoryFilter(opt.value)}
                        variant={categoryFilter === opt.value ? "default" : "outline"}
                        className="w-full text-sm justify-start"
                      >
                        {opt.label}
                      </Button>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="lg:col-span-9">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle className="text-sm font-semibold">
                  Documents ({documents.length})
                </CardTitle>
                <div className="flex items-center gap-2">
                  <Badge variant={documents.length > 0 ? "secondary" : "default"}>
                    {documents.length} documents
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                {documents.length === 0 ? (
                  <div className="p-8 text-center">
                    <p className="text-muted-foreground">No documents found.</p>
                    <Button
                      onClick={() => {
                        // Scroll to upload section
                      }}
                      variant="secondary"
                    >
                      Upload your first document
                    </Button>
                  </div>
                ) : (
                  <div className="divide-y divide-border">
                    {documents.map((doc) => (
                      <div key={doc.id} className="p-4 hover:bg-secondary/30 transition-colors">
                        <DocumentCard
                          document={doc}
                          onDelete={() => handleDelete(doc.id)}
                          onDownload={() => handleDownload(doc.id)}
                        />
                      </div>
                    ))}
                  </div>
                )}
                {hasMore && (
                  <div className="p-4 text-center">
                    <Button
                      variant="outline"
                      onClick={() => loadDocuments(false)}
                      className="w-full"
                    >
                      Load more
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
