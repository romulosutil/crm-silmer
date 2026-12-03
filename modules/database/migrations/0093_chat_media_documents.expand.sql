-- MED-35: uploaded documents and internally generated order PDFs have distinct origins.
ALTER TABLE crm.chat_media
  DROP CONSTRAINT chat_media_kind_origin_check,
  ADD CONSTRAINT chat_media_kind_origin_check CHECK (
    (kind IN ('image','audio','video') AND origin IN ('attachment','recording')) OR
    (kind='document' AND origin='attachment'
      AND (declared_mime_type IN ('application/pdf','application/msword','text/csv','application/vnd.ms-excel')) IS TRUE
      AND (detected_mime_type IS NULL OR detected_mime_type=declared_mime_type)) OR
    (kind='document' AND origin='order_pdf' AND declared_mime_type IS NOT DISTINCT FROM 'application/pdf'
      AND detected_mime_type IS NOT DISTINCT FROM 'application/pdf')
  );
