using System;
using System.IO;
using System.Drawing;
using System.Drawing.Imaging;
using System.Linq;
using System.Text;
using System.Threading;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Windows.Media.Ocr;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;
using H=System.IntPtr;

class SerumHelper {
    delegate bool CB(H h,H p);
    [DllImport("user32")] static extern bool EnumWindows(CB cb,H p);
    [DllImport("user32")] static extern bool EnumChildWindows(H w,CB cb,H p);
    [DllImport("user32")] static extern bool IsWindowVisible(H h);
    [DllImport("user32")] static extern bool IsWindowEnabled(H h);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(H h,out uint p);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetWindowText(H h,StringBuilder b,int sz);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetClassName(H h,StringBuilder b,int sz);
    [DllImport("user32")] static extern bool GetWindowRect(H h,[Out]int[] r);
    [DllImport("user32")] static extern H GetForegroundWindow();
    [DllImport("user32")] static extern bool SetForegroundWindow(H h);
    [DllImport("user32")] static extern bool SetProcessDPIAware();
    [DllImport("user32")] static extern H WindowFromPoint(Point p);
    [DllImport("user32")] static extern bool IsChild(H parent,H child);
    [DllImport("kernel32")] static extern H OpenProcess(int access,bool inherit,uint pid);
    [DllImport("kernel32")] static extern bool CloseHandle(H handle);
    [DllImport("kernel32",CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(H handle,int flags,StringBuilder b,ref int length);
    [DllImport("user32")] static extern bool PrintWindow(H hwnd,H dc,uint f);
    static H main,editor,view;
    static uint pid;
    static bool processVerified;
    static string plugin,doc,capture;
    static string Title(H h){var b=new StringBuilder(512);GetWindowText(h,b,512);return b.ToString();}
    static string Class(H h){var b=new StringBuilder(256);GetClassName(h,b,256);return b.ToString();}
    static uint Pid(H h){uint p;GetWindowThreadProcessId(h,out p);return p;}
    static List<H> Windows(H h){
        var list=new List<H>();
        CB cb=(w,p)=>{if(IsWindowVisible(w))list.Add(w);return true;};
        if(h==H.Zero)EnumWindows(cb,H.Zero);else EnumChildWindows(h,cb,H.Zero);
        return list;
    }
    static bool Song(H h){return Class(h)=="CCLWindowClass" && (Title(h)==doc||Title(h)==doc+"*");}
    static void Find(){
        main=Windows(H.Zero).Single(Song);
        pid=Pid(main);
        H proc=OpenProcess(4096,false,pid);
        if(proc!=H.Zero){
            try{
                var b=new StringBuilder(1024);int n=b.Capacity;
                if(!QueryFullProcessImageName(proc,0,b,ref n)||!String.Equals(Path.GetFileName(b.ToString()),"Studio Pro.exe",StringComparison.OrdinalIgnoreCase))
                    throw new Exception("Unexpected host process");
                processVerified=true;
            } finally { CloseHandle(proc); }
        }
        var editors=Windows(H.Zero).Where(h=>Pid(h)==pid && Class(h)=="CCLShadowWindowClass" && Title(h).StartsWith("Serum 2")).ToArray();
        if(editors.Length==0)return;
        editor=editors.Single(h=>Title(h)==plugin);
        view=Windows(editor).Single(h=>Pid(h)==pid && Class(h).StartsWith("VSTGUI"));
    }
    static Rectangle Rect(){
        var r=new int[4];
        if(!GetWindowRect(view,r))throw new Exception("Missing Serum view");
        return Rectangle.FromLTRB(r[0],r[1],r[2],r[3]);
    }
    static Bitmap Snap(){
        var r=Rect();var b=new Bitmap(r.Width,r.Height);
        using(var g=Graphics.FromImage(b))g.CopyFromScreen(r.Location,Point.Empty,r.Size);
        return b;
    }
    static Bitmap Diagnostic(){
        var r=Rect();var b=new Bitmap(r.Width,r.Height);
        using(var g=Graphics.FromImage(b)){
            H dc=g.GetHdc();try{ PrintWindow(view,dc,2); } finally{g.ReleaseHdc(dc);}
        }
        return b;
    }
    static string Read(Bitmap image) {
        using(var ms=new MemoryStream()){
            image.Save(ms,ImageFormat.Png);
            using(var stream=new InMemoryRandomAccessStream()){
                var writer=new DataWriter(stream);writer.WriteBytes(ms.ToArray());writer.StoreAsync().AsTask().Wait();writer.DetachStream();
                stream.Seek(0);
                var dec=BitmapDecoder.CreateAsync(stream).AsTask().Result;
                using(var bitmap=dec.GetSoftwareBitmapAsync().AsTask().Result){
                    var engine=OcrEngine.TryCreateFromLanguage(new Windows.Globalization.Language("en-US")) ?? OcrEngine.TryCreateFromUserProfileLanguages();
                    if(engine==null)throw new Exception("Windows OCR language missing");
                    return engine.RecognizeAsync(bitmap).AsTask().Result.Text;
                }
            }
        }
    }
    [StructLayout(LayoutKind.Explicit,Size=40)]
    struct Input {
        [FieldOffset(0)] public int type;
        [FieldOffset(8)] public ushort vk;
        [FieldOffset(10)] public ushort scan;
        [FieldOffset(12)] public uint flags;
        [FieldOffset(20)] public uint mouse;
    }
    [DllImport("user32")] static extern uint SendInput(uint count,Input[] inputs,int size);
    [DllImport("user32")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32")] static extern short GetAsyncKeyState(int key);
    static Rectangle bounds;
    static double scale;
    static void Guard(){
        if(!processVerified)throw new Exception("Cannot verify Studio Pro.exe in this Windows session");
        if(GetForegroundWindow()!=editor || !Song(main) || Pid(main)!=pid || Pid(editor)!=pid ||
           Title(editor)!=plugin || !IsWindowEnabled(editor) || !IsWindowVisible(view) ||
           !IsChild(editor,view) || Pid(view)!=pid || Rect()!=bounds)
            throw new Exception("Serum editor lost focus or changed");
        foreach(int vk in new[]{1,2,16,17,18,91,92})
            if(GetAsyncKeyState(vk)<0) throw new Exception("Release mouse and modifier keys");
    }
    static void Send(params Input[] inputs){
        Guard();
        if(SendInput((uint)inputs.Length,inputs,40)!=inputs.Length) throw new Exception("Windows rejected SendInput");
        Thread.Sleep(80);
    }
    static int S(int n){return (int)Math.Round(scale*n);}
    static void Click(int x,int y){
        Guard();
        var pt=new Point(bounds.X+S(x),bounds.Y+S(y));
        if(WindowFromPoint(pt)!=view)throw new Exception("Serum control is covered");
        if(!SetCursorPos(pt.X,pt.Y)) throw new Exception("Windows denied cursor access. Run in interactive desktop.");
        Thread.Sleep(45);
        if(WindowFromPoint(System.Windows.Forms.Cursor.Position)!=view || System.Windows.Forms.Cursor.Position!=pt)
            throw new Exception("Pointer moved: "+System.Windows.Forms.Cursor.Position+" expected "+pt);
        Send(new Input{mouse=2},new Input{mouse=4});
    }
    static Input Key(int k,bool up){return new Input{type=1,vk=(ushort)k,flags=up?2u:0u};}
    static bool Browser(){
        string s=Norm(Region(244,99,694,26));
        return s.Contains("name") && s.Contains("location") && s.Contains("category");
    }
    static void TypeQuery(string text){
        if(text.Length==0 || text.Length>100 || text.Any(Char.IsControl)) throw new Exception("Invalid search text");
        Send(Key(17,false),Key(65,false),Key(65,true),Key(17,true));
        var inputs=new List<Input>();
        foreach(char ch in text){
            inputs.Add(new Input{type=1,scan=ch,flags=4});
            inputs.Add(new Input{type=1,scan=ch,flags=6});
        }
        Send(inputs.ToArray());
        Send(Key(13,false),Key(13,true));
    }
    static string Region(int x,int y,int w,int h,int zoom=4){
        Guard();
        using(var b=Snap())
        using(var crop=new Bitmap(w*zoom,h*zoom)){
            using(var g=Graphics.FromImage(crop))
                g.DrawImage(b,new Rectangle(0,0,crop.Width,crop.Height),new Rectangle(S(x),S(y),S(w),S(h)),GraphicsUnit.Pixel);
            return Read(crop);
        }
    }
    static string Norm(string s){return new string(s.ToLowerInvariant().Where(Char.IsLetterOrDigit).ToArray());}
    static bool Match(string a,string b){return Norm(a).Length>0 && Norm(a)==Norm(b);}
    static void Focus(){
        bounds=Rect();scale=bounds.Width/1190.0;
        if(Math.Abs(bounds.Height-740*scale)>4) throw new Exception("Unknown Serum size");
        if(GetForegroundWindow()!=editor)SetForegroundWindow(editor);
        for(int i=0;i<40 && GetForegroundWindow()!=editor;i++)Thread.Sleep(100);
        Guard();
        Thread.Sleep(180);
    }
    [DllImport("user32")] static extern bool PostMessage(H h,int msg,H w,H l);
    [DllImport("user32")] static extern H GetWindow(H h,uint cmd);
    static bool searched;
    static void Checkpoint(){
        Console.WriteLine("CHECK");
        Console.Out.Flush();
        if(Console.ReadLine()!="GO")throw new Exception("Transport or session changed");
        Guard();
    }
    static void SaveFailure(){
        try{
            if(view==H.Zero || Pid(view)!=pid || !IsChild(editor,view))return;
            using(var b=GetForegroundWindow()==editor?Snap():Diagnostic())b.Save(capture,ImageFormat.Png);
        }catch{}
    }
    static void Cancel(){
        try{
            H fg=GetForegroundWindow();
            if(processVerified && searched && fg==editor)Send(Key(27,false),Key(27,true));
            else if(processVerified && searched && fg!=H.Zero && Pid(fg)==pid && Class(fg)=="#32770" &&
                    GetWindow(fg,4)==editor && Title(editor)==plugin && GetForegroundWindow()==fg){
                PostMessage(fg,0x100,new H(27),H.Zero);
                PostMessage(fg,0x101,new H(27),H.Zero);
            }
        }catch{}
    }
    static bool Row(string file,string location){
        foreach(int zoom in new[]{3,4,6}){
            if(Match(Region(270,127,216,26,zoom),file) &&
               (Match(Region(495,127,194,27),location) || Match(Region(495,127,194,26,zoom),location)))return true;
        }
        return false;
    }
    static void Run(string file,string location,string title){
        Focus();
        if(!Norm(Region(0,0,164,65)).Contains("serum"))throw new Exception("Unknown Serum skin");
        Checkpoint();
        if(!Browser()){
            string tabs=Norm(Region(165,0,340,65));
            if(!tabs.Contains("matrix") || !tabs.Contains("global")) throw new Exception("Cannot identify browser toggle");
            Click(1010,17);
            Thread.Sleep(380);
            if(!Browser())throw new Exception("Could not identify Serum browser");
        }
        Checkpoint();
        Click(323,84);
        searched=true;
        Thread.Sleep(130);
        TypeQuery(file);
        Thread.Sleep(550);
        for(int pass=0;pass<2;pass++){
            if(!Browser())throw new Exception("Browser closed");
            string row=Region(270,127,218,27), folder=Region(495,127,194,27);
            if(!Row(file,location))throw new Exception("Search mismatch: "+row+" / "+folder);
            if(pass==0)Checkpoint();
        }
        Click(325,140);
        // Some builds load on a single click, others need a double click.
        if(Browser() && Row(file,location))Click(325,140);
        Thread.Sleep(500);
        for(int i=0;i<8;i++){
            string current=Region(535,2,365,31);
            string alternative=Region(535,2,365,31,3);
            if(Match(current,file)||Match(current,title)||Match(alternative,file)||Match(alternative,title)){
                Guard();Console.WriteLine("MATCH");return;
            }
            Thread.Sleep(300);
        }
        throw new Exception("Serum title did not confirm load");
    }
    [STAThread] static int Main(string[] a){
        Console.OutputEncoding=new UTF8Encoding(false);
        SetProcessDPIAware();
        try{
            doc="Studio Pro - "+a[1];plugin=a[2];capture=a[3];
            Find();
            if(a[0]=="probe"){
                if(!processVerified)throw new Exception("Cannot verify Studio Pro.exe. Use the interactive desktop.");
                if(editor==H.Zero && (!IsWindowEnabled(main)||Windows(H.Zero).Any(w=>Pid(w)==pid && Class(w)=="CCLShadowWindowClass")))
                    throw new Exception("Another editor or dialog open");
                Console.WriteLine(editor.ToInt64());return 0;
            }
            if(editor==H.Zero||editor.ToString()!=a[4])throw new Exception("Serum window changed");
            if(a[0]=="close"){
                if(!processVerified||!IsWindowEnabled(editor)||!Song(main)||Title(editor)!=plugin||!PostMessage(editor,16,H.Zero,H.Zero))
                    throw new Exception("Cannot safely close editor");
                return 0;
            }
            if(a[0]=="diagnose"){
                bounds=Rect();searched=true;SaveFailure();Cancel();return 0;
            }
            if(a[0]!="run")throw new Exception("Bad operation");
            using(var mutex=new Mutex(false,@"Local\McpSerumFactoryUI")){
                if(!mutex.WaitOne(0))throw new Exception("Serum UI busy");
                try{Run(a[5],a[6],a[7]);}finally{mutex.ReleaseMutex();}
            }
            return 0;
        }catch(Exception e){
            SaveFailure();Cancel();
            Console.Error.WriteLine(e.GetBaseException().Message);return 1;
        }
    }
}
