#pragma once
#include "public.sdk/source/vst/moduleinfo/json.h"
#include <filesystem>
#include <deque>
#include <charconv>
#include <fstream>
#include <chrono>
#include <thread>
#include <memory>
#include <string_view>

namespace inspect {
namespace fs=std::filesystem;
inline int64_t utcMs(){
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

// Disk operations are confined to the resident's helper thread. The analyzer
// produces one immutable snapshot on demand, never a stream of files.
struct Mailbox {
    fs::path dir;
    std::string session,pcm,ids[2];
    // Node normally unlinks on completion. Bound abandoned transfer lifetimes
    // if the client disconnects or is killed mid-request.
    std::deque<std::pair<uint64_t,fs::path>> transfers;
    HANDLE rpc=INVALID_HANDLE_VALUE;
    std::atomic<int> wanted{0};
    std::atomic<std::shared_ptr<const std::string>> reply;
    std::jthread worker;
    bool publish(const wchar_t* name,const std::string& data){
        auto file=dir/name;
        auto temp=file;
        temp+=L".tmp";
        std::ofstream out(temp,std::ios::binary|std::ios::trunc);
        out<<data;
        out.close();
        if(!out) return false;
        for(int i=0;i<5;i++){
            if(MoveFileExW(temp.c_str(),file.c_str(),MOVEFILE_REPLACE_EXISTING)) return true;
            Sleep(10);
        }
        DeleteFileW(temp.c_str());
        return false;
    }
    struct Request{
        std::string id,target,op,a,b;
        int64_t version=0,expires=0;
    };
    static Request parse(const std::string& raw){
        Request r;
        // Bound nesting before entering the recursive SDK JSON parser.
        if(std::count_if(raw.begin(),raw.end(),[](char c){return c=='{'||c=='[';})>32) return {};
        std::unique_ptr<json_value_s,decltype(&free)> root(json_parse(raw.data(),raw.size()),free);
        auto obj=root?json_value_as_object(root.get()):nullptr;
        if(!obj) return {};
        for(auto p=obj->start;p;p=p->next){
            std::string_view k(p->name->string,p->name->string_size);
            if(k=="args"){
                if(auto args=json_value_as_object(p->value)) for(auto item=args->start;item;item=item->next){
                    auto str=json_value_as_string(item->value);
                    if(!str) continue;
                    std::string_view key(item->name->string,item->name->string_size);
                    if(key=="a") r.a.assign(str->string,str->string_size);
                    if(key=="b") r.b.assign(str->string,str->string_size);
                }
            }
            if(auto s=json_value_as_string(p->value)){
                std::string v(s->string,s->string_size);
                if(k=="id")r.id=v;
                if(k=="session")r.target=v;
                if(k=="op")r.op=v;
            }
            if(auto n=json_value_as_number(p->value)){
                int64_t v=0;
                auto end=n->number+n->number_size;
                auto result=std::from_chars(n->number,end,v);
                if(result.ec!=std::errc{}||result.ptr!=end) return {};
                if(k=="protocol")r.version=v;
                if(k=="expires")r.expires=v;
            }
        }
        if(r.id.size()!=36||r.id.find_first_not_of("0123456789abcdef-")!=std::string::npos) return {};
        return r;
    }
    std::string snapshot(std::stop_token stop,int type){
        reply.store(nullptr);
        wanted.store(type);
        while(!stop.stop_requested()){
            if(auto data=reply.load()) return *data;
            Sleep(5);
        }
        return {};
    }
    std::string dispatch(std::stop_token stop,const Request& r){
        auto now=utcMs();
        if(r.id.empty()||r.target!=session||r.expires<=now||r.expires>now+10000) return {};
        bool window=r.op!="snapshot";
        std::string error;
        if(r.version!=1) error="unsupported_protocol";
        else if(window&&r.op!="compare"&&r.op!="capture"&&r.op!="spectrum"&&r.op!="stereo"&&r.op!="sibilance")
            error="unsupported_operation";
        else if(window&&(r.a.empty()||(r.op=="compare"?(r.b.empty()||r.b==r.a):!r.b.empty())))
            error="invalid_sources";
        ids[0]=r.a;ids[1]=r.b;
        auto data=snapshot(stop,window&&error.empty()?3:2);
        if(data.empty()||r.expires<=utcMs()) return {};
        if(window&&error.empty()){
            std::wstring name(r.id.begin(),r.id.end());
            if(pcm.empty()) error="no_audio";
            else if(!publish((name+L".pcm").c_str(),pcm)) error="window_write";
            else transfers.emplace_back(GetTickCount64()+60000,dir/(name+L".pcm"));
        }
        std::string prefix="{\"id\":\""+r.id+"\",";
        if(!error.empty()) prefix+="\"error\":\""+error+"\",";
        return prefix+data.substr(1);
    }
    void run(std::stop_token stop,bool resident){
        auto request=dir/L"request.json";
        uint64_t next=0,connected=0;
        bool sent=false;
        std::string last,raw;
        FILETIME seen{};
        while(!stop.stop_requested()){
            while(!transfers.empty()&&transfers.front().first<=GetTickCount64()){
                DeleteFileW(transfers.front().second.c_str());
                transfers.pop_front();
            }
            if(!connected){
                if(ConnectNamedPipe(rpc,nullptr)||GetLastError()==ERROR_PIPE_CONNECTED){
                    connected=GetTickCount64();sent=false;raw.clear();
                }
            }
            if(connected){
                DWORD available=0,n=0;
                bool ok=PeekNamedPipe(rpc,nullptr,0,nullptr,&available,nullptr);
                if(ok&&!sent&&available){
                    char buf[4096];
                    ok=ReadFile(rpc,buf,std::min<DWORD>(sizeof buf,available),&n,nullptr);
                    if(ok) raw.append(buf,n);
                    if(raw.size()>32768) ok=false;
                    if(ok&&raw.find('\n')!=std::string::npos){
                        auto data=dispatch(stop,parse(raw));
                        ok=!data.empty()&&WriteFile(rpc,data.data(),DWORD(data.size()),&n,nullptr)&&n==data.size();
                        sent=true;
                    }
                }
                if(!ok||GetTickCount64()-connected>2500){
                    DisconnectNamedPipe(rpc);connected=0;
                }
            }
            if(!resident){Sleep(connected?5:40);continue;}
            if(GetTickCount64()>=next){
                auto data=snapshot(stop,1);
                if(!data.empty()) publish(L"heartbeat.json",data);
                next=GetTickCount64()+1850;
            }
            WIN32_FILE_ATTRIBUTE_DATA attr{};
            if(GetFileAttributesExW(request.c_str(),GetFileExInfoStandard,&attr)&&
               CompareFileTime(&seen,&attr.ftLastWriteTime)!=0&&!attr.nFileSizeHigh&&attr.nFileSizeLow<=32768){
                std::string raw(attr.nFileSizeLow,'\0');
                std::ifstream in(request,std::ios::binary);
                if(in.read(raw.data(),raw.size())){
                    in.close();
                    seen=attr.ftLastWriteTime;
                    auto r=parse(raw);
                    auto now=utcMs();
                    if(!r.id.empty()&&r.id!=last&&r.target==session&&r.expires>now&&r.expires<=now+10000){
                        last=r.id;
                        auto data=dispatch(stop,r);
                        if(!data.empty()) publish(L"response.json",data);

                    }
                }
            }
            Sleep(connected?5:60);
        }
        CloseHandle(rpc);
        if(resident) DeleteFileW((dir/L"heartbeat.json").c_str());
    }
    bool start(bool resident,const char* pipe,SECURITY_ATTRIBUTES& sa){
        wchar_t home[32768];
        DWORD n=GetEnvironmentVariableW(L"STUDIO_ONE_MCP_HOME",home,32768);
        bool useProfile=!n;
        if(useProfile) n=GetEnvironmentVariableW(L"USERPROFILE",home,32768);
        if(!n||n>=32768||!fs::path(home).is_absolute()) return false;
        dir=fs::path(home);
        if(useProfile) dir/=L".studio-one-mcp";
        dir/=L"inspector";
        std::error_code ec;
        fs::create_directories(dir,ec);
        if(ec&&resident) return false;
        LARGE_INTEGER q;QueryPerformanceCounter(&q);
        session=std::to_string(GetCurrentProcessId())+"-"+std::to_string(q.QuadPart);
        rpc=CreateNamedPipeA((std::string(pipe)+".window").c_str(),
            PIPE_ACCESS_DUPLEX|FILE_FLAG_FIRST_PIPE_INSTANCE,PIPE_TYPE_BYTE|PIPE_NOWAIT|PIPE_REJECT_REMOTE_CLIENTS,
            1,65536,32768,100,&sa);
        if(rpc==INVALID_HANDLE_VALUE) return false;
        worker=std::jthread([this,resident](std::stop_token stop){run(stop,resident);});
        return true;
    }
};
}
