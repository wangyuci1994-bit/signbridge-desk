import asyncio, subprocess
from playwright.async_api import async_playwright

async def main():
    subprocess.run(["ffmpeg","-y","-loglevel","error","-f","lavfi","-i","testsrc=size=320x240:rate=15","-t","2","-pix_fmt","yuv420p","/tmp/asl_sample.mp4"], check=True)
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        pg = await b.new_page(viewport={"width":1440,"height":1150})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        await pg.goto("http://127.0.0.1:18793/")
        await pg.wait_for_timeout(500)
        await pg.set_input_files("#aslFile", "/tmp/asl_sample.mp4")
        await pg.wait_for_timeout(1500)
        print("recognized:", await pg.inner_text("#signerText"))
        await pg.click("button.chip >> nth=1")
        await pg.wait_for_timeout(800)
        print("avatar img visible:", await pg.is_visible("#avatarImg"))
        await pg.fill("#staffText", "Your prescription will be ready in fifteen minutes.")
        await pg.click("#staffSend")
        await pg.wait_for_timeout(800)
        print("log items:", await pg.locator("#logList li").count())
        print("correction visible:", await pg.is_visible("#correctForm"))
        await pg.screenshot(path="/workspace/iris5-hackathon/screens/demo-flow.png", full_page=True)
        await pg.check("#contrastToggle")
        await pg.screenshot(path="/workspace/iris5-hackathon/screens/demo-contrast.png", full_page=True)
        print("errors:", errors)
        await b.close()
asyncio.run(main())
