/**
 * UploadDropzone component - drag-and-drop file upload with progress tracking.
 * Follows the approved dark enterprise SaaS design system.
 */

import React, { useState, useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import api from "@/lib/api";

/**
 * UploadDropzone component.
 * @param {Object} props - Component props
 * @param {string} props.organizationId - Organization UUID
 * @param {Function} props.onUploadComplete - Callback when upload completes
 */
export default function UploadDropzone({ organizationId, onUploadComplete }) {
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [stage, setStage] = useState("idle"); // idle, registering, uploading, indexing, complete
  const fileInputRef = useRef(null);

  const ALLOWED_TYPES = [
    "application/pdf",
    "text/plain",
    "text/markdown",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "text/html",
  ];
  const MAX_SIZE = 25 * 1024 * 1024; // 25 MB

  const handleFileChange = (e) => {
    const selectedFile = e.target.files[0];
    if (selectedFile) {
      validateAndSetFile(selectedFile);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    const droppedFile = e.dataTransfer.files[0];
    if (droppedFile) {
      validateAndSetFile(droppedFile);
    }
  };

  const validateAndSetFile = (selectedFile) => {
    setError("");
    if (!ALLOWED_TYPES.includes(selectedFile.type)) {
      setError(`Unsupported file type: ${selectedFile.type}`);
      return;
    }
    if (selectedFile.size > MAX_SIZE) {
      setError("File size exceeds 25 MB limit");
      return;
    }
    setFile(selectedFile);
  };

  const handleUpload = async () => {
    if (!file) return;
    setError("");
    setUploading(true);
    setProgress(0);
    setStage("registering");

    try {
      // Step 1: Register document with backend to get presigned URL
      const registerResponse = await api.post("/documents", {
        title: file.name.replace(/\.[^/.]+$/, ""),
        fileName: file.name,
        mimeType: file.type,
        fileSize: file.size.toString(),
        category: "general",
      });

      const { document, uploadUrl, uploadFields } = registerResponse.data.data;
      setStage("uploading");

      // Step 2: Upload directly to S3 with real progress tracking via XMLHttpRequest
      await new Promise((resolve, reject) => {
        const formData = new FormData();
        formData.append("key", uploadFields.key);
        formData.append("Content-Type", uploadFields["Content-Type"]);
        formData.append("file", file);

        const xhr = new XMLHttpRequest();
        xhr.open("POST", uploadUrl, true);

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            const percent = Math.round((event.loaded / event.total) * 100);
            setProgress(percent);
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve();
          } else {
            reject(new Error(`S3 upload failed with status ${xhr.status}`));
          }
        };

        xhr.onerror = () => {
          reject(new Error("S3 upload failed"));
        };

        xhr.send(formData);
      });

      setStage("indexing");
      setProgress(100);

      // Step 3: Notify backend that upload is complete (mark as processing)
      await api.post("/documents/processing", {
        documentId: document.id,
      });

      setStage("complete");
      onUploadComplete(document);
    } catch (err) {
      setError(err.response?.data?.error?.message || err.message || "Upload failed");
      setUploading(false);
      setStage("idle");
    } finally {
      if (stage !== "complete") {
        setUploading(false);
      }
    }
  };

  const handleRemove = () => {
    setFile(null);
    setError("");
    setProgress(0);
    setStage("idle");
    setUploading(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  return (
    <Card className="w-full max-w-2xl">
      <CardHeader>
        <CardTitle className="text-xl">Upload Document</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {!file && (
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDrop}
            className="border-2 border-dashed border-border rounded-lg p-8 text-center hover:border-primary/50 transition-colors cursor-pointer"
          >
            <p className="text-sm text-muted-foreground mb-2">
              Drag and drop a file here, or click to browse
            </p>
            <Input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              className="hidden"
            />
            <Button
              onClick={() => fileInputRef.current.click()}
              variant="secondary"
            >
              Browse files
            </Button>
            <p className="text-xs text-muted-foreground mt-2">
              PDF, TXT, MD, DOCX, HTML • Max 25 MB
            </p>
          </div>
        )}
        {file && (
          <div className="space-y-3">
            <div className="flex items-center justify-between p-3 rounded-lg bg-secondary/50 border border-border">
              <div className="flex items-center gap-3">
                <span className="text-sm font-medium">{file.name}</span>
                <span className="text-xs text-muted-foreground">
                  {(file.size / 1024 / 1024).toFixed(2)} MB
                </span>
              </div>
              <Button size="sm" variant="destructive" onClick={handleRemove}>
                Remove
              </Button>
            </div>
            {uploading && (
              <div className="space-y-2">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>{stage}</span>
                  <span>{progress}%</span>
                </div>
                <div className="w-full bg-secondary rounded-full h-2">
                  <div
                    className="bg-primary h-2 rounded-full"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              </div>
            )}
            {error && (
              <div className="p-3 rounded-md bg-destructive/10 text-destructive text-sm border border-destructive/20">
                {error}
              </div>
            )}
          </div>
        )}
        {!uploading && file && !error && (
          <div className="flex gap-2">
            <Button
              onClick={handleUpload}
              className="flex-1"
              disabled={uploading}
            >
              Start Upload
            </Button>
            <Button variant="outline" onClick={handleRemove}>
              Cancel
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
