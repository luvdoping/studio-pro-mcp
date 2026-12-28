#pragma once
#include <vector>

// Analyzer only. A window is valid within one contiguous meter epoch.
struct History {
    std::vector<float> samples;
    size_t cursor=0, used=0;
    void reset(double rate,U channels){
        cursor=used=0;
        samples.resize(size_t(std::min(rate,96000.)*6)*channels);
    }
    void append(const Block& b){
        for(U i=0;i<b.frames;i++) for(U c=0;c<b.channels;c++){
            samples[cursor++]=float(b.pcm[c][i]);
            if(cursor==samples.size()) cursor=0;
        }
        used=std::min(samples.size(),used+b.frames*b.channels);
    }
    void copy(std::string& dest) const {
        size_t start=(cursor+samples.size()-used)%samples.size();
        size_t head=std::min(used,samples.size()-start);
        dest.append(reinterpret_cast<const char*>(samples.data()+start),head*sizeof(float));
        dest.append(reinterpret_cast<const char*>(samples.data()),(used-head)*sizeof(float));
    }
};
