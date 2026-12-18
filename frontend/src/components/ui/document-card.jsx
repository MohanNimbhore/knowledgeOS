/**
 * DocumentCard component - displays a document with status and actions.
 * Follows the approved dark enterprise SaaS design system.
 */

import React from "react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * DocumentCard component.
 * @param {Object} props - Component props
 * @param {Object} props.document - Document object
 * @param {Function} props.onDelete - Delete handler
 * @param {Function} props.onDownload - Download handler
 */
export default function DocumentCard({ document, onDelete, onDownload }) {
  const statusColors = {
    uploading: "bg-secondary text-secondary-foreground",
    processing: "bg-primary text-primary-foreground animate-pulse",
    indexed: "bg-green-500/10 text-green-400 border border-green-500/20",
    error: "bg-destructive/10 text-destructive border border-destructive/20",
  };

  return (
    <Card className="overflow-hidden border border-border hover:border-primary/50 transition-colors">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium truncate mr-2">{document.title}</CardTitle>
        <Badge variant="default" className={cn(
          statusColors[document.status],
          "text-xs"
        )}>
          {document.status.charAt(0).toUpperCase() + document.status.slice(1)}
        </Badge>
      </CardHeader>
      <CardContent className="pt-0">
        <div className="flex items-center gap-2 text-xs text-muted-foreground mb-3">
          <span>{document.file_name}</span>
          <span>•</span>
          <span>{(document.file_size / 1024 / 1024).toFixed(2)} MB</span>
          <span>•</span>
          <span>{document.category || "Uncategorized"}</span>
        </div>
        <div className="text-xs text-muted-foreground mb-3">
          {document.chunk_count > 0 ? `${document.chunk_count} chunks indexed` : "Not yet indexed"}
        </div>
      </CardContent>
      <CardFooter className="flex flex-row items-center justify-between pt-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            if (onDownload) {
              onDownload(document.id);
            }
          }}
          disabled={document.status !== "indexed"}
        >
          Download
        </Button>
        <Button
          size="sm"
          variant="destructive"
          onClick={onDelete}
          disabled={document.status === "processing"}
        >
          Delete
        </Button>
      </CardFooter>
    </Card>
  );
}
