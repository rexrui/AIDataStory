export function initialState(view='graph'){
 return {view,query:{text:'',type:'',subtype:'',topic:''},draftText:'',selectedId:null,
   camera:{x:0,y:0,scale:1},list:{sort:'relevance',scrollTop:0}};
}
