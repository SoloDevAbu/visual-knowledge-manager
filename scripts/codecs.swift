// Disposable, standalone WKWebView probe. No app permissions or user files.
import Cocoa
import WebKit

let app = NSApplication.shared
let configuration = WKWebViewConfiguration()
configuration.mediaTypesRequiringUserActionForPlayback = []
configuration.websiteDataStore = .nonPersistent()
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 300, height: 160), configuration: configuration)
let window = NSWindow(contentRect: view.frame, styleMask: [.titled], backing: .buffered, defer: false)
window.contentView = view
window.orderFront(nil)

final class Report: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        print("::notice::WKWebView probe \(message.body)")
        exit(0)
    }
}
view.configuration.userContentController.add(Report(), name: "result")
let probe = try String(contentsOfFile: "scripts/codecs.mjs", encoding: .utf8).replacingOccurrences(of: "export async", with: "async")
view.loadHTMLString("""
<script>
\(probe)
probe().then(hints=>{
 const report=playback=>webkit.messageHandlers.result.postMessage(JSON.stringify({hints,playback}))
 const bytes=new Uint8Array(16044), d=new DataView(bytes.buffer)
 bytes.set(new TextEncoder().encode("RIFF    WAVEfmt "))
 d.setUint32(4,bytes.length-8,true)
 d.setUint32(16,16,true)
 d.setUint16(20,1,true)
 d.setUint16(22,1,true)
 d.setUint32(24,8000,true)
 d.setUint32(28,8000,true)
 d.setUint16(32,1,true)
 d.setUint16(34,8,true)
 bytes.set(new TextEncoder().encode("data"),36)
 d.setUint32(40,bytes.length-44,true)
 bytes.fill(128,44)
 const el=new Audio(URL.createObjectURL(new Blob([bytes],{type:"audio/wav"})))
 el.muted=true
 el.ontimeupdate=()=>{if(el.currentTime>0)report("PCM WAV clock advanced")}
 el.play().catch(e=>report(e.name))
 setTimeout(()=>report("no playback observed"),5000)
})
</script>
""", baseURL: nil)
DispatchQueue.main.asyncAfter(deadline: .now() + 20) { print("::notice::WKWebView probe did not respond"); exit(1) }
app.run()
