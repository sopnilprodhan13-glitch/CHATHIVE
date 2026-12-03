/**
 * ChatHive Optional Cloudflare R2 Multipart Upload Worker
 * Bind an R2 bucket named `CHATHIVE_BUCKET` and set `PUBLIC_BUCKET_URL` in Worker settings.
 */
export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/multipart/create') {
      const { fileName, contentType } = await request.json();
      const key = `${Date.now()}_${String(fileName || 'file').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const upload = await env.CHATHIVE_BUCKET.createMultipartUpload(key, {
        httpMetadata: { contentType: contentType || 'application/octet-stream' }
      });
      return Response.json({ key, uploadId: upload.uploadId }, { headers: cors });
    }

    if (request.method === 'POST' && url.pathname === '/multipart/sign-part') {
      const { key, uploadId, partNumber } = await request.json();
      const uploadUrl = `${url.origin}/multipart/upload-part?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`;
      return Response.json({ uploadUrl }, { headers: cors });
    }

    if (request.method === 'PUT' && url.pathname === '/multipart/upload-part') {
      const key = url.searchParams.get('key');
      const uploadId = url.searchParams.get('uploadId');
      const partNumber = Number(url.searchParams.get('partNumber'));
      const upload = env.CHATHIVE_BUCKET.resumeMultipartUpload(key, uploadId);
      const uploadedPart = await upload.uploadPart(partNumber, request.body);
      return Response.json(
        { etag: uploadedPart.etag },
        { headers: { ...cors, ETag: uploadedPart.etag } }
      );
    }

    if (request.method === 'POST' && url.pathname === '/multipart/complete') {
      const { key, uploadId, parts } = await request.json();
      const upload = env.CHATHIVE_BUCKET.resumeMultipartUpload(key, uploadId);
      await upload.complete(parts.map((p) => ({ partNumber: p.PartNumber, etag: p.ETag })));
      const base = (env.PUBLIC_BUCKET_URL || url.origin).replace(/\/$/, '');
      return Response.json({ downloadUrl: `${base}/file/${encodeURIComponent(key)}` }, { headers: cors });
    }

    if (request.method === 'GET' && url.pathname.startsWith('/file/')) {
      const key = decodeURIComponent(url.pathname.slice('/file/'.length));
      const obj = await env.CHATHIVE_BUCKET.get(key);
      if (!obj) return new Response('Not Found', { status: 404, headers: cors });
      return new Response(obj.body, {
        headers: {
          ...cors,
          'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${key}"`
        }
      });
    }

    return new Response('ChatHive R2 Worker Ready', { headers: cors });
  }
};
