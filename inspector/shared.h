#pragma once
#include <windows.h>
#include <sddl.h>
#include <atomic>
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <cstdio>
#include <new>

namespace inspect {
using U = uint32_t;
using Counter = std::atomic<uint64_t>;
static_assert(Counter::is_always_lock_free && std::atomic<U>::is_always_lock_free);
constexpr U Magic=0x494e5301, Slots=16, Frames=256, Capacity=512;
constexpr const char* labels[]={"Auto","VOX_PRE","VOX_POST","COMP_PRE","COMP_POST","BEAT","ALL_VOX","MASTER_PRE","MASTER","CUSTOM_1","CUSTOM_2","CUSTOM_3","CUSTOM_4"};
constexpr U Last=12;
constexpr int64_t Unknown=INT64_MIN;

struct Block {
    uint64_t offset;
    int64_t position;
    U frames, channels, epoch, label;
    double rate;
    double pcm[2][Frames];
};
struct alignas(64) Ring {
    std::atomic<U> magic{}, label{}, active{};
    U pid;
    uint64_t id;
    alignas(64) Counter written{}, dropped{};
    alignas(64) Counter read{};
    Block blocks[Capacity];

    // One writer, one reader. A full ring drops analysis frames only.
    template<class T>
    void publish(T** src,U channels,U n,double rate,uint64_t offset,int64_t pos,U epoch,U point,uint64_t silent) noexcept {
        auto w=written.load(std::memory_order_relaxed);
        auto used=w-read.load(std::memory_order_acquire);
        if(used>=Capacity || (n+Frames-1)/Frames>Capacity-used){
            dropped.fetch_add(n,std::memory_order_relaxed);
            return;
        }
        for(U i=0;i<n;i+=Frames){
            auto& b=blocks[w++%Capacity];
            b.offset=offset+i; b.position=pos==Unknown?Unknown:pos+i;
            b.frames=std::min(n-i,Frames); b.channels=channels;
            b.rate=rate; b.epoch=epoch; b.label=point;
            for(U c=0;c<channels;c++){
                if(silent&(1ull<<c)) std::fill_n(b.pcm[c],b.frames,0.);
                else std::copy_n(src[c]+i,b.frames,b.pcm[c]);
            }
        }
        written.store(w,std::memory_order_release);
    }
};
struct Security {
    SECURITY_ATTRIBUTES sa{sizeof(SECURITY_ATTRIBUTES),nullptr,FALSE};
    Security(){
        HANDLE token;
        if(!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token)) return;
        alignas(TOKEN_USER) BYTE buf[512]; DWORD n;
        LPWSTR sid=nullptr;
        if(GetTokenInformation(token,TokenUser,buf,sizeof(buf),&n)&&
            ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(buf)->User.Sid,&sid)){
            wchar_t acl[512];
            // AppContainer processes need both the user's and their own package SID.
            alignas(TOKEN_APPCONTAINER_INFORMATION) BYTE pkg[512];
            LPWSTR app=nullptr;
            if(GetTokenInformation(token,TokenAppContainerSid,pkg,sizeof(pkg),&n)){
                auto id=reinterpret_cast<TOKEN_APPCONTAINER_INFORMATION*>(pkg)->TokenAppContainer;
                if(id) ConvertSidToStringSidW(id,&app);
            }
            if(app){
                swprintf_s(acl,L"D:P(A;;GA;;;%s)(A;;GA;;;%s)",sid,app);
                LocalFree(app);
            }else swprintf_s(acl,L"D:P(A;;GA;;;%s)",sid);
            ConvertStringSecurityDescriptorToSecurityDescriptorW(acl,SDDL_REVISION_1,&sa.lpSecurityDescriptor,nullptr);
            LocalFree(sid);
        }
        CloseHandle(token);
    }
    ~Security(){ if(sa.lpSecurityDescriptor) LocalFree(sa.lpSecurityDescriptor); }
};
inline void name(char* buf,int slot){
#ifdef INSPECT_TEST
    std::snprintf(buf,64,"Local\\McpInspector.test.v1.%d",slot);
#else
    std::snprintf(buf,64,"Local\\McpInspector.v1.%d",slot);
#endif
}
struct Mapping {
    HANDLE handle=nullptr;
    Ring* ring=nullptr;
    Mapping()=default;
    Mapping(const Mapping&)=delete;
    ~Mapping(){close();}
    void close(){
        if(ring) UnmapViewOfFile(ring);
        if(handle) CloseHandle(handle);
        ring=nullptr; handle=nullptr;
    }
    bool view(){
        if(handle) ring=static_cast<Ring*>(MapViewOfFile(handle,FILE_MAP_READ|FILE_MAP_WRITE,0,0,sizeof(Ring)));
        if(!ring) close();
        return ring!=nullptr;
    }
    void create(){
        Security sec;
        if(!sec.sa.lpSecurityDescriptor) return;
        for(int i=0;i<Slots;i++){
            char id[64]; name(id,i);
            handle=CreateFileMappingA(INVALID_HANDLE_VALUE,&sec.sa,PAGE_READWRITE,0,sizeof(Ring),id);
            if(!handle) continue;
            if(GetLastError()==ERROR_ALREADY_EXISTS){close();continue;}
            if(!view()) return;
            new(ring) Ring{};
            LARGE_INTEGER now; QueryPerformanceCounter(&now);
            ring->pid=GetCurrentProcessId();
            ring->id=uint64_t(now.QuadPart)*Slots+i;
            ring->magic.store(Magic,std::memory_order_release);
            return;
        }
    }
    bool open(int slot){
        char id[64]; name(id,slot);
        handle=OpenFileMappingA(FILE_MAP_READ|FILE_MAP_WRITE,FALSE,id);
        if(view() && ring->magic.load(std::memory_order_acquire)==Magic) return true;
        close(); return false;
    }
};
}
