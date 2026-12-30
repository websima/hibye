const endpoint = "https://api.github.com/repos/websima/hibye/releases/latest";
const repository = "https://github.com/websima/hibye";

function versionParts(tag) {
  if(typeof tag!=="string" || !/^v?(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){1,3}$/.test(tag)) return null;
  const parts=tag.replace(/^v/,"").split(".").map(Number);
  return parts.some(Boolean) && parts.every(n=>n<=65535) ? parts : null;
}

export function newer(tag,current) {
  const a=versionParts(tag), b=versionParts(current);
  if(!a || !b) return false;
  for(let i=0;i<4;i++) {
    const diff=(a[i]||0)-(b[i]||0);
    if(diff) return diff>0;
  }
  return false;
}

// Only construct links to the project's release assets, including for cached data.
export function packageUrl(tag) {
  if(!versionParts(tag)) return null;
  return repository+"/releases/download/"+tag+"/hibye-"+tag.replace(/^v/,"")+".zip";
}

export async function latestRelease() {
  const response=await fetch(endpoint,{
    credentials:"omit",referrerPolicy:"no-referrer",redirect:"error",cache:"no-store",
    signal:AbortSignal.timeout(12000)
  });
  if(!response.ok) throw Error("GitHub "+response.status);
  const release=await response.json();
  const tag=release?.tag_name, url=packageUrl(tag);
  if(!url || release.draft!==false || release.prerelease!==false || !Array.isArray(release.assets))
    throw Error("Invalid release");
  for(const item of release.assets) {
    if(typeof item?.name!=="string" || typeof item.state!=="string" ||
       typeof item.browser_download_url!=="string" || !Number.isSafeInteger(item.size) || item.size<0)
      throw Error("Invalid release asset");
  }
  const ready=release.assets.some(item=>item.state==="uploaded" && item.size>0 &&
    item.browser_download_url===url && item.name===url.split("/").pop());
  return {tag,ready};
}
