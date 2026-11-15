// Do not inspect params, load historical claims, or acquire a media client.
function retiredResponse() {
  return new Response(null, {
    status: 410,
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET() {
  return retiredResponse();
}

export async function HEAD() {
  return retiredResponse();
}
