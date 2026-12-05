def split_chunks(text):
    return text.split("\n\n")


def merge_chunks(chunks):
    return "\n\n".join(chunks)