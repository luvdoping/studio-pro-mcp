#include "meter.h"
#include <memory>
#include <iostream>
#include "mailbox.h"

using namespace inspect;
#include "history.h"
namespace {
struct Receiver {
    Mapping map;
    History history;
    std::unique_ptr<Meter> meter;
    uint64_t expected=0, updated=0, gaps=0;
    int64_t nextPos=Unknown;
    U epoch=0,label=0;

    void poll(int index,bool discover){
        if(!map.ring){
            if(!discover||!map.open(index)) return;
            // Do not attribute queued PCM from a previous reader to a new run.
            auto& r=*map.ring;
            r.read.store(r.written.load());
            gaps=0; updated=0;
        }
        auto& r=*map.ring;
        if(r.magic.load()!=Magic){
            map.close(); meter.reset(); return;
        }
        auto read=r.read.load(std::memory_order_relaxed);
        auto end=std::min(r.written.load(std::memory_order_acquire),read+64);
        for(;read<end;read++){
            const Block& b=r.blocks[read%Capacity];
            if(b.channels<1||b.channels>2||!b.frames||b.frames>Frames||
                !(b.rate>=8000&&b.rate<=384000)||b.label>Last){
                gaps++;meter.reset();continue;
            }
            if(meter&&b.offset!=expected) gaps++;
            if(!meter||b.offset!=expected||epoch!=b.epoch||label!=b.label||
                b.rate!=meter->fs||b.channels!=meter->channels||
                (nextPos!=Unknown&&b.position!=Unknown&&nextPos!=b.position)){
                history.reset(b.rate,b.channels);
                meter=std::make_unique<Meter>(b.rate,b.channels);
            }
            epoch=b.epoch;label=b.label;
            expected=b.offset+b.frames;
            nextPos=b.position==Unknown?Unknown:b.position+b.frames;
            history.append(b);
            meter->feed(b);
            updated=GetTickCount64();
        }
        r.read.store(read,std::memory_order_release);
        // Drop the reader's handle periodically. A dead host cannot leave
        // a permanently occupied slot even when its destructor did not run.
        if(discover){
            auto id=r.id;
            map.close();
            if(!map.open(index)||map.ring->id!=id){map.close();meter.reset();}
        }
    }
    void emit(std::ostream& out,bool detail){
        auto& r=*map.ring;
        auto point=r.label.load();
        auto age=GetTickCount64()-updated;
        bool fresh=meter&&point==label&&age<1000&&r.active.load();
        out<<"{\"id\":\""<<r.id<<"\",\"pid\":"<<r.pid
           <<",\"point\":\""<<(point<=Last?labels[point]:"Unknown")<<"\",\"active\":"<<(r.active.load()?"true":"false")
           <<",\"ageMs\":"<<(updated?std::to_string(age):"null")
           <<",\"droppedFrames\":"<<r.dropped.load()<<",\"discontinuities\":"<<gaps
           <<",\"fresh\":"<<(fresh?"true":"false");
        if(fresh&&detail) out<<",\"windowFrames\":"<<history.used/meter->channels
            <<",\"endSample\":"<<(nextPos==Unknown?"null":std::to_string(nextPos));
        if(detail) out<<",\"meter\":"<<(fresh?meter->json():"null");
        out<<"}";
    }
};
}

int wmain(int argc,wchar_t** argv){
    bool resident=(argc==2||(argc==4&&!wcscmp(argv[2],L"--home")))&&!wcscmp(argv[1],L"--resident");
    if(resident&&argc==4&&!SetEnvironmentVariableW(L"STUDIO_ONE_MCP_HOME",argv[3])) return 6;
    bool stopping=argc==2&&!wcscmp(argv[1],L"--stop");
    if(argc>1&&!resident&&!stopping) return 1;
    Security sec;
    if(!sec.sa.lpSecurityDescriptor) return 2;
#ifdef INSPECT_TEST
    const auto pipeName=R"(\\.\pipe\LOCAL\McpAudioInspector.test.v1)";
#else
    const auto pipeName=R"(\\.\pipe\LOCAL\McpAudioInspector.v1)";
#endif
#ifdef INSPECT_TEST
    constexpr auto mutexName=L"Local\\McpInspectorAnalyzer.test.v1";
#else
    constexpr auto mutexName=L"Local\\McpInspectorAnalyzer.v1";
#endif
    auto eventName=std::wstring(mutexName)+L".stop";
    if(stopping){
        HANDLE existing=OpenEventW(EVENT_MODIFY_STATE,FALSE,eventName.c_str());
        if(!existing) return GetLastError()==ERROR_FILE_NOT_FOUND?0:5;
        bool sent=SetEvent(existing);
        CloseHandle(existing);
        return sent?0:5;
    }
    HANDLE singleton=CreateMutexW(&sec.sa,FALSE,mutexName);
    if(!singleton||GetLastError()==ERROR_ALREADY_EXISTS) return 4;
    HANDLE stop=CreateEventW(&sec.sa,TRUE,FALSE,eventName.c_str());
    if(!stop) return 5;
    HANDLE pipe=CreateNamedPipeA(pipeName,
        PIPE_ACCESS_DUPLEX|FILE_FLAG_FIRST_PIPE_INSTANCE,
        PIPE_TYPE_BYTE|PIPE_READMODE_BYTE|PIPE_NOWAIT|PIPE_REJECT_REMOTE_CLIENTS,
        1,65536,4096,100,&sec.sa);
    if(pipe==INVALID_HANDLE_VALUE){std::cerr<<"pipe "<<GetLastError();return 3;}
    Receiver slots[Slots];
    Mailbox mailbox;
    if(!mailbox.start(resident,pipeName,sec.sa)) return 6;
    auto encode=[&](bool detail){
        std::ostringstream s;
        s<<"{\"windowVersion\":1,\"protocol\":1,\"capacity\":"<<Slots<<",\"pid\":"<<GetCurrentProcessId()
         <<",\"resident\":"<<(resident?"true":"false")<<",\"session\":\""<<mailbox.session
         <<"\",\"timeMs\":"<<utcMs()<<",\"instances\":[";
        bool first=true;
        for(auto& slot:slots) if(slot.map.ring){
            if(!first) s<<",";
            first=false; slot.emit(s,detail);
        }
        s<<"]}\n";
        return s.str();
    };
    auto lastClient=GetTickCount64();
    uint64_t nextScan=0,sentAt=0;
    bool connected=false;
    for(;;){
        auto now=GetTickCount64();
        bool scan=now>=nextScan,any=false;
        bool streaming=false;
        if(scan) nextScan=now+500;
        for(int i=0;i<Slots;i++){
            slots[i].poll(i,scan);
            any|=slots[i].map.ring!=nullptr;
            if(slots[i].map.ring&&slots[i].updated&&GetTickCount64()-slots[i].updated<150) streaming=true;
        }
        if(int type=mailbox.wanted.exchange(0)){
            if(type==3){
                mailbox.pcm.clear();
                for(auto& id:mailbox.ids) if(!id.empty()){
                    for(auto& slot:slots) if(slot.map.ring&&slot.meter&&std::to_string(slot.map.ring->id)==id)
                        slot.history.copy(mailbox.pcm);
                }
            }
            mailbox.reply.store(std::make_shared<const std::string>(encode(type!=1)));
        }
        if(!connected){
            if(ConnectNamedPipe(pipe,nullptr)||GetLastError()==ERROR_PIPE_CONNECTED){
                connected=true; lastClient=now;sentAt=now;
                auto str=encode(true); DWORD n;
                if(!WriteFile(pipe,str.data(),DWORD(str.size()),&n,nullptr)||n!=str.size()){
                    DisconnectNamedPipe(pipe);connected=false;
                }
            }
        }else if(!PeekNamedPipe(pipe,nullptr,0,nullptr,nullptr,nullptr)||now-sentAt>1500){
            DisconnectNamedPipe(pipe); connected=false;
        }
        if(!resident&&now-lastClient>300000) break;
        if(WaitForSingleObject(stop,streaming?4:connected?10:any?25:60)==WAIT_OBJECT_0) break;
    }
    if(mailbox.worker.joinable()){
        mailbox.worker.request_stop();
        mailbox.worker.join();
    }
    CloseHandle(pipe);
    CloseHandle(stop);
    CloseHandle(singleton);
    return 0;
}
